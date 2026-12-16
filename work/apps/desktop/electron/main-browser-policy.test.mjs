import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MAIN_SOURCE = await readFile(new URL("./main.mjs", import.meta.url), "utf8");
const GATEWAY_SOURCE = await readFile(
  new URL("./browser-automation-gateway.mjs", import.meta.url),
  "utf8",
);
// 内嵌浏览器面板 + 菜单浮层已拆到 browser-panel.mjs;browser 相关断言改读新模块源码。
const BROWSER_PANEL_SOURCE = await readFile(new URL("./browser-panel.mjs", import.meta.url), "utf8");
const PRELOAD_SOURCE = await readFile(new URL("./preload.mjs", import.meta.url), "utf8");
// 渲染层的浏览器桥方法落在 ipc/browser.mjs（preload 装配）。
const IPC_BROWSER_SOURCE = await readFile(new URL("./ipc/browser.mjs", import.meta.url), "utf8");
// shell recovery + 导航守卫已拆到 security/shell-recovery.mjs;recovery 相关断言改读新模块源码。
const SHELL_RECOVERY_SOURCE = await readFile(new URL("./security/shell-recovery.mjs", import.meta.url), "utf8");
// 退出态已收敛到 quit-lifecycle.mjs;shutdown 文档载荷断言改读新模块源码。
const QUIT_LIFECYCLE_SOURCE = await readFile(new URL("./quit-lifecycle.mjs", import.meta.url), "utf8");

function ipcHandler(name, nextName) {
  const startMarker = `shellIpcMain.handle("${name}"`;
  const endMarker = `shellIpcMain.handle("${nextName}"`;
  const start = BROWSER_PANEL_SOURCE.indexOf(startMarker);
  const end = BROWSER_PANEL_SOURCE.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  assert.notEqual(end, -1, `missing ${endMarker}`);
  return BROWSER_PANEL_SOURCE.slice(start, end);
}

function sourceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  assert.notEqual(end, -1, `missing ${endMarker}`);
  return source.slice(start, end);
}

test("菜单覆盖层加载地址与信任的文档 URL 同源，不再另拼 file:// 路径", () => {
  // 防回归：覆盖层曾用 loadFile() 打开 file://…/app-dist/overlay.html，而信任 URL
  // 由 shellDocumentUrl 派生为 mobilework-shell://app/overlay.html；协议不同 →
  // did-start-navigation 判越权 → 关视图 → 菜单打不开且 invoke 永不返回。
  const loadSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "async function loadMenuOverlayRenderer(",
    "async function ensureMenuOverlayView(",
  );
  assert.match(loadSource, /await view\.webContents\.loadURL\(MENU_OVERLAY_DOCUMENT_URL\);/);
  assert.doesNotMatch(loadSource, /loadFile\(/);
  assert.match(
    BROWSER_PANEL_SOURCE,
    /const MENU_OVERLAY_DOCUMENT_URL = new URL\(\s*MENU_OVERLAY_HTML,\s*new URL\("\."\, shellDocumentUrl\)/,
  );
});

test("覆盖层视图在加载失败或展示途中被销毁时结算在途请求", () => {
  const loadFailureSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "    menuOverlayView = view;",
    "  function hideMenuOverlay(",
  );
  assert.match(loadFailureSource, /console\.warn\("\[menu-overlay\] failed to load renderer"/);
  assert.match(loadFailureSource, /return null;/);

  const destroyedSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    'view.webContents.once("destroyed"',
    "menuOverlayView = view;",
  );
  assert.match(destroyedSource, /request\.settle\(null\)/);

  const presentSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "  async function presentMenuOverlay(request) {",
    "  function showShellMenuOverlay(payload) {",
  );
  assert.match(presentSource, /if \(!view \|\| showSerial !== menuOverlayShowSerial \|\| menuOverlayView !== view\) \{\s*settle\(null\);/);
  assert.match(presentSource, /view\.webContents\.isDestroyed\(\)/);
});

test("new browser tabs stay blank until an explicit navigation", () => {
  assert.match(BROWSER_PANEL_SOURCE, /const BROWSER_DEFAULT_URL = "about:blank";/);

  const createTabHandler = ipcHandler(
    "mobilework:browser:createTab",
    "mobilework:browser:closeTab",
  );
  assert.match(
    createTabHandler,
    /typeof url === "string" && url\.trim\(\) \? url : BROWSER_DEFAULT_URL/,
  );

  const createTabStart = BROWSER_PANEL_SOURCE.indexOf("function createBrowserTab(");
  const createTabEnd = BROWSER_PANEL_SOURCE.indexOf("function detachBrowserView(", createTabStart);
  const createTabSource = BROWSER_PANEL_SOURCE.slice(createTabStart, createTabEnd);
  assert.match(createTabSource, /shouldOpenBrowserTabTargetExternally\(targetUrl\)/);
  assert.doesNotMatch(createTabSource, /shouldOpenBrowserWindowTargetExternally\(targetUrl\)/);
});

test("browser tabs receive the compatible partition User-Agent before WebContents creation", () => {
  const sessionSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "function getEmbeddedBrowserSession()",
    "function resetMenuOverlayReady(",
  );
  assert.match(sessionSource, /session\.fromPartition\(BROWSER_SESSION_PARTITION\)/);
  assert.match(sessionSource, /browserSession\.getUserAgent\(\)/);
  assert.match(sessionSource, /app\.getName\(\)/);
  assert.match(sessionSource, /browserSession\.setUserAgent\(normalizeEmbeddedBrowserUserAgent\(/);

  const createTabSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "function createBrowserTab(",
    "function detachBrowserView(",
  );
  const sessionIndex = createTabSource.indexOf("const browserSession = getEmbeddedBrowserSession()");
  const viewIndex = createTabSource.indexOf("new WebContentsView(");
  assert.notEqual(sessionIndex, -1);
  assert.notEqual(viewIndex, -1);
  assert.ok(sessionIndex < viewIndex);
  assert.match(createTabSource, /session: browserSession/);
  assert.doesNotMatch(createTabSource, /partition:/);

  const menuOverlaySource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "async function ensureMenuOverlayView()",
    "function hideMenuOverlay(",
  );
  assert.doesNotMatch(menuOverlaySource, /getEmbeddedBrowserSession|session: browserSession/);
});

test("the browser.open_url action accepts only absolute HTTP or HTTPS URLs", () => {
  const openUrlSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "async function openBrowserUrl(",
    "function getBrowserTab(",
  );
  assert.match(openUrlSource, /const url = normalizeHttpBrowserUrl\(rawUrl\);/);
  assert.doesNotMatch(openUrlSource, /normalizeBrowserUrl\(rawUrl\)/);
});

test("standard target creation falls back to the last foreground display scope and activates the new tab", () => {
  const createSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "function createBrowserTab(",
    "function detachBrowserView(",
  );
  assert.match(
    createSource,
    /\{ displayScope = activeBrowserDisplayScope, select = true \} = \{\}/,
  );

  const adapterSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "browserAutomationTargets: Object.freeze({",
    "closeAutomationBrowserTabs()",
  );
  assert.match(
    BROWSER_PANEL_SOURCE,
    /let activeBrowserDisplayScope = null;\s+let lastActiveBrowserDisplayScope = null;/,
  );
  const activateScopeSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "function activateBrowserScope(",
    "function attachBrowserView(",
  );
  assert.match(
    activateScopeSource,
    /activeBrowserDisplayScope = scope;\s+if \(scope\) lastActiveBrowserDisplayScope = scope;/,
  );
  assert.match(
    adapterSource,
    /create\(url\) \{\s+const tab = createBrowserTab\(url, \{\s+displayScope: activeBrowserDisplayScope \?\? lastActiveBrowserDisplayScope,\s+select: true,\s+\}\);/,
  );
  assert.match(adapterSource, /activate\(tabId\)/);
  assert.match(
    adapterSource,
    /selectBrowserTab\(tabId\)/,
  );
  assert.match(adapterSource, /revealBrowserPanel\(tab\.displayScope\)/);
  assert.match(
    GATEWAY_SOURCE,
    /const created = await targets\.create\(url\);[\s\S]*activated = await targets\.activate\(targetId\) !== false;/,
  );

  const destroySource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "function destroyBrowserView(",
    "function registerIpc(",
  );
  assert.match(
    destroySource,
    /activeBrowserDisplayScope = null;\s+lastActiveBrowserDisplayScope = null;/,
  );
});

test("panel-opened forwards the scoped browser state to the renderer", () => {
  assert.match(
    PRELOAD_SOURCE,
    /onPanelOpened\(callback\) \{\s+const handler = \(_event, state\) => callback\(state\);/,
  );
  assert.match(
    BROWSER_PANEL_SOURCE,
    /sendToRenderer\("mobilework:browser:panel-opened", browserStatePayload\(scope\)\)/,
  );
});

test("browser panel snapshots reject stale active tabs and every shutdown path closes all tabs", () => {
  const stateSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "function browserStatePayload(",
    "function sendBrowserStateForTab(",
  );
  assert.match(stateSource, /const tabs = listBrowserTabs\(scope\)/);
  assert.match(stateSource, /tabs\.some\(\(tab\) => tab\.id === state\.activeTabId\)/);

  const destroySource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "function destroyBrowserView(",
    "function registerIpc(",
  );
  const snapshotIndex = destroySource.indexOf("const tabs = [...browserTabs.values()]");
  const clearIndex = destroySource.indexOf("browserTabs.clear()", snapshotIndex);
  for (const [name, index] of Object.entries({
    snapshotIndex,
    clearIndex,
  })) {
    assert.notEqual(index, -1, `missing browser destroy phase: ${name}`);
  }
  assert.ok(snapshotIndex < clearIndex);

  const closeAllSource = sourceBetween(
    BROWSER_PANEL_SOURCE,
    "closeAutomationBrowserTabs()",
    "menuOverlayDocumentUrl:",
  );
  assert.match(closeAllSource, /const tabIds = \[\.\.\.browserTabs\.keys\(\)\]/);
  assert.match(closeAllSource, /for \(const tabId of tabIds\) closeBrowserTab\(tabId\)/);
  assert.match(MAIN_SOURCE, /mwOidc\.setBeforeAutoLogout\(async \(\) => \{\s+browserPanel\.closeAutomationBrowserTabs\(\);/);
  assert.match(MAIN_SOURCE, /beforeAuthLogout: async \(\) => \{\s+browserPanel\.closeAutomationBrowserTabs\(\);/);
});

test("the standard gateway is wired directly to browserTabs and has no login resume gate", () => {
  assert.match(
    MAIN_SOURCE,
    /createBrowserAutomationGateway\(\{\s+targets: browserPanel\.browserAutomationTargets,/,
  );
  assert.doesNotMatch(MAIN_SOURCE, /afterAuthLogin|resumeBrowserAutomationAfterLogin/);
  assert.doesNotMatch(GATEWAY_SOURCE, /capability|registrationEpoch|lease|tombstone/i);
});

test("gateway startup failure is logged without blocking later background services", () => {
  const startupSource = sourceBetween(
    MAIN_SOURCE,
    "modelServicesReady = (async () => {",
    "await hydrateFromStore(mwListModels).catch(() => {});",
  );
  const gatewaySource = sourceBetween(
    startupSource,
    "await browserAutomationGateway.start()",
    "await startUiControlServer()",
  );

  assert.match(gatewaySource, /\.catch\(\(error\) => \{/);
  assert.match(gatewaySource, /\[browser-automation\] gateway failed to start:/);
  assert.match(gatewaySource, /fileLog\.log\("main", "error",/);
  assert.doesNotMatch(gatewaySource, /\bthrow\b/);

  const gatewayIndex = startupSource.indexOf("await browserAutomationGateway.start()");
  const uiControlIndex = startupSource.indexOf("await startUiControlServer()");
  const modelProxyIndex = startupSource.indexOf("await startModelProxy(");
  assert.ok(gatewayIndex < uiControlIndex);
  assert.ok(uiControlIndex < modelProxyIndex);
});

test("startup housekeeping runs parallel to window creation with structural ordering edges", () => {
  // 内务链（§6.4 建窗前瘦身）在 whenReady 的 createMainWindow 之前启动、与建窗并行。
  const whenReadySource = sourceBetween(
    MAIN_SOURCE,
    "app.whenReady().then(async () => {",
    "const win = await createMainWindow();",
  );
  assert.match(whenReadySource, /startupHousekeepingPromise = \(async \(\) => \{/);
  // 五项爬入项收进内务链（各自保留 catch 语义、Promise.all 并行）。
  const housekeepingSource = sourceBetween(
    MAIN_SOURCE,
    "startupHousekeepingPromise = (async () => {",
    "void ensureRequiredSystemSkillsBootstrap();",
  );
  assert.match(housekeepingSource, /Promise\.all\(/);
  assert.match(housekeepingSource, /reconcileExpertStore\(\{/);
  assert.match(housekeepingSource, /bootstrapKnowledgeDirs\(\)/);
  assert.match(housekeepingSource, /migrateLegacyWorkspaceRegistryToServerIfNeeded\(/);
  assert.match(housekeepingSource, /logVaultStatus\(\)/);
  assert.match(housekeepingSource, /routeIncomingOidcCallbacks\(oidcCallbackLinksFromArgv\(process\.argv\)\)/);
  // 排序边 1：引擎引导读 server.json / engineStart 前 await 内务链。
  const bootSource = sourceBetween(
    MAIN_SOURCE,
    "async function bootRuntimeForSelectedWorkspace() {",
    "const list = await readBootWorkspaceSource();",
  );
  assert.match(bootSource, /await startupHousekeepingPromise/);
  // 排序边 2：后台服务链消费工作区列表前 await 内务链。
  const backgroundSource = sourceBetween(
    MAIN_SOURCE,
    "modelServicesReady = (async () => {",
    "await browserAutomationGateway.start()",
  );
  assert.match(backgroundSource, /await startupHousekeepingPromise/);
});

test("background services and engine prewarm start before window creation", () => {
  // 后台服务链与引擎预热零窗口依赖，建窗前 fire-and-forget、与窗口加载并行；
  // 仅窗口依赖项（对话框 / 更新协调器）留在建窗后。
  const whenReadySource = sourceBetween(
    MAIN_SOURCE,
    "app.whenReady().then(async () => {",
    'app.on("activate"',
  );
  const chainIndex = whenReadySource.indexOf("[boot] background services starting (pre-window)");
  const prewarmIndex = whenReadySource.indexOf("engine prewarm disabled by MW_ENGINE_PREWARM=0");
  const createWindowIndex = whenReadySource.indexOf("const win = await createMainWindow();");
  assert.notEqual(chainIndex, -1, "missing pre-window background services chain");
  assert.notEqual(prewarmIndex, -1, "missing engine prewarm block");
  assert.notEqual(createWindowIndex, -1, "missing createMainWindow call");
  assert.ok(chainIndex < createWindowIndex);
  assert.ok(prewarmIndex < createWindowIndex);
  assert.ok(whenReadySource.indexOf("dialog.showMessageBox(win") > createWindowIndex);
  assert.ok(whenReadySource.indexOf("setupUpdateCoordinator()") > createWindowIndex);
  assert.doesNotMatch(whenReadySource, /background services starting \(post-window\)/);
});

test("exhausted shell recovery cannot leave a hidden untrusted window", () => {
  assert.match(SHELL_RECOVERY_SOURCE, /function enterShellRecoveryFailureState\(/);
  assert.match(SHELL_RECOVERY_SOURCE, /dialog\.showErrorBox\(/);
  assert.match(SHELL_RECOVERY_SOURCE, /try \{ win\.destroy\(\); \}/);
  // 恢复失败路径:setQuitting()(置 main 的 isQuitting)后立即 app.quit()。
  assert.match(SHELL_RECOVERY_SOURCE, /setQuitting\(\);\s+app\.quit\(\);/);
  assert.doesNotMatch(SHELL_RECOVERY_SOURCE, /recovery-exhausted/);
});

test("boot fallback failure error carries both attempted workspaces (A5)", () => {
  // 渲染层不再自行换工作区重试,失败呈现依赖主进程错误体包含两次尝试。
  assert.match(MAIN_SOURCE, /catch \(fallbackError\)/);
  assert.match(MAIN_SOURCE, /Engine start failed for selected workspace \(\$\{workspaceRoot\}\): \$\{selectedMessage\}; `/);
  assert.match(MAIN_SOURCE, /`fallback workspace \(\$\{fallbackRoot\}\): \$\{fallbackMessage\}`/);
  // 合并错误必须透传 errorId/errorCode/causeCode,渲染层才能解析细分错误码。
  assert.match(MAIN_SOURCE, /"errorId", "errorCode", "causeCode"/);
});

test("did-fail-load is wired into shell recovery, bootstrap failure has an explicit exit", () => {
  // 可信文档加载失败走恢复路径(单飞去重依赖恢复状态机);
  assert.match(SHELL_RECOVERY_SOURCE, /webContents\.on\("did-fail-load"/);
  assert.match(SHELL_RECOVERY_SOURCE, /void recoverTrustedShellDocument\("did-fail-load"/);
  // ERR_ABORTED(-3) 被忽略,避免恢复自身的 stop() 自触发循环。
  assert.match(SHELL_RECOVERY_SOURCE, /errorCode === -3/);
  // 非可信 URL 的失败仅记录(不触发恢复):log 分支在恢复分支之前 return。
  assert.match(SHELL_RECOVERY_SOURCE, /!isMainWindowAllowedNavigation\(validatedURL\)/);
  // whenReady 链尾有兜底 catch,走 handleBootstrapFailure 统一出口。
  assert.match(SHELL_RECOVERY_SOURCE, /function handleBootstrapFailure\(/);
  assert.match(MAIN_SOURCE, /whenReady bootstrap failed/);
  assert.match(MAIN_SOURCE, /shellRecovery\.handleBootstrapFailure\(message\)/);
});

test("the internal shutdown document bypasses recovery only while quitting", () => {
  // 退出态收敛后:shutdownDocumentUrl 是 quit-lifecycle 的载荷(初始 null),
  // shell-recovery 经 getShellQuitState 注入读取;写入在 showShutdownScreen。
  assert.match(QUIT_LIFECYCLE_SOURCE, /let shutdownDocumentUrl = null;/);
  assert.match(
    SHELL_RECOVERY_SOURCE,
    /isQuitting && typeof shutdownDocumentUrl === "string" && url === shutdownDocumentUrl/,
  );
  assert.match(
    MAIN_SOURCE,
    /void win\.webContents\.loadURL\(quitLifecycle\.shutdownDocumentUrl\)\.catch\(\(\) => undefined\);/,
  );
  assert.match(MAIN_SOURCE, /quitLifecycle\.requestQuit\(\);\s+showShutdownScreen\(\);/);
});

test("user-initiated external links open in the session side browser without shell recovery", () => {
  // will-navigate（可取消、文档未变）把用户点外链登记下来并转交渲染层；
  // 恢复仍由 did-start-navigation 兜底，但命中「已被 will-navigate 取消」时跳过。
  assert.match(SHELL_RECOVERY_SOURCE, /function handleUserInitiatedNavigation\(url, correlationId\)/);
  assert.match(SHELL_RECOVERY_SOURCE, /openUserInitiatedExternalLink\(url, correlationId\)/);
  assert.match(SHELL_RECOVERY_SOURCE, /recovery-suppressed:will-navigate-handled/);
  assert.match(SHELL_RECOVERY_SOURCE, /wasUserNavigationHandled\(url\)/);
  // 整页恢复前先隐藏两块原生浏览器视图（旧工作台面板 + 灵犀浏览器接管视图）。
  assert.match(SHELL_RECOVERY_SOURCE, /hideEmbeddedBrowserSurfacesSafely\(\);\s+win\.hide\(\);/);
  assert.match(MAIN_SOURCE, /openUserInitiatedExternalLink: \(url, correlationId\)/);
  assert.match(
    MAIN_SOURCE,
    /win\.webContents\.send\(INNER_BROWSER_OPEN_EXTERNAL_LINK_CHANNEL, \{ url, correlationId \}\)/,
  );
  assert.match(MAIN_SOURCE, /browserPanel\.hideBrowserView\(\);/);
  assert.match(MAIN_SOURCE, /browserWindowManager\.hideTakeoverViews\(\);/);
  // 渲染层收到事件后走内置浏览器 openUrl；主进程打开成功会再通知展开侧栏。
  assert.match(
    IPC_BROWSER_SOURCE,
    /onOpenExternalLink\(callback\) \{\s+const listener = \(_event, payload\) => callback\(payload\);/,
  );
  assert.match(PRELOAD_SOURCE, /createBrowserApi\(\{ ipcRenderer, invoke: invokeIpc \}\)/);
});

test("shell openExternal IPC 只放行 http(s)/mailto，拒绝写脱敏审计并返回结构化结果", () => {
  const handler = sourceBetween(
    MAIN_SOURCE,
    'shellIpcMain.handle("mobilework:shell:openExternal"',
    'shellIpcMain.handle("mobilework:shell:relaunch"',
  );
  // 协议判定交给 browser-links.mjs 的唯一白名单，不在 main.mjs 另写一套。
  assert.match(handler, /if \(!isAllowedExternalUrl\(url\)\)/);
  // 拒绝：脱敏 URL 写 warn 日志 + 结构化返回（旧调用方 await 后不会产生未捕获 rejection）。
  assert.match(handler, /\[security\] external-open blocked reason=blocked_protocol target=\$\{sanitizedUrlForLog\(url\)\}/);
  assert.match(handler, /return \{ ok: false, reason: "blocked_protocol" \}/);
  assert.match(handler, /return \{ ok: true \}/);
  // 旧的“仅判非空”校验必须已被替换。
  assert.doesNotMatch(handler, /url\.trim\(\)\.length > 0/);
  assert.match(MAIN_SOURCE, /import \{ isAllowedExternalUrl \} from "\.\/browser-links\.mjs";/);
  assert.match(MAIN_SOURCE, /import \{ sanitizedUrlForLog \} from "\.\/security\/url-log\.mjs";/);
});

test("主窗口 window.open 使用同一外链白名单，file/smb/自定义协议不再交 OS", () => {
  const handler = sourceBetween(
    SHELL_RECOVERY_SOURCE,
    "win.webContents.setWindowOpenHandler(({ url }) => {",
    'win.webContents.on("will-navigate"',
  );
  assert.match(handler, /if \(isAllowedExternalUrl\(url\)\) \{/);
  assert.match(handler, /void shell\.openExternal\(url\)/);
  assert.match(
    handler,
    /auditShellNavigation\("new-window-blocked-protocol", url, correlationId\)/,
  );
  // 旧的“非 inert 即放行”判定不得再出现在主窗口守卫里。
  assert.doesNotMatch(handler, /shouldOpenBrowserWindowTargetExternally/);
  assert.match(
    SHELL_RECOVERY_SOURCE,
    /import \{\s+isAllowedExternalUrl,\s+isHttpUrl,\s+isLocalWindowOpenTarget,\s+\} from "\.\.\/browser-links\.mjs";/,
  );
  // 浏览器面板保持 mailto-only，不因主窗口收紧而放宽。
  assert.match(BROWSER_PANEL_SOURCE, /shouldOpenBrowserTabTargetExternally\(targetUrl\)/);
});
