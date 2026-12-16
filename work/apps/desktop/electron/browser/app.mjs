import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { readdir } from 'fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import {
    BROWSER_IDLE_TIMEOUT_MS,
    BROWSER_IDLE_CHECK_INTERVAL_MS,
    INNER_BROWSER_DISPLAY_STATE_CHANNEL,
    INNER_BROWSER_GET_ZOOM_FACTOR_CHANNEL,
    INNER_BROWSER_SYNC_PRESENTATION_CHANNEL,
    INNER_BROWSER_BEGIN_TAKEOVER_CHANNEL,
    INNER_BROWSER_ACK_INTERACTION_CHANNEL,
    INNER_BROWSER_STARTUP_READY_CHANNEL,
    INNER_BROWSER_CLEAR_SESSION_CACHE_CHANNEL,
    INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL,
    INNER_BROWSER_CLOSE_PANEL_CHANNEL,
    INNER_BROWSER_CREATE_CHANNEL,
    INNER_BROWSER_DELETE_VIEW_CHANNEL,
    INNER_BROWSER_DOWNLOAD_CANCEL_CHANNEL,
    INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL,
    INNER_BROWSER_END_TAKEOVER_CHANNEL,
    INNER_BROWSER_FILE_CHOOSER_CHANNEL,
    INNER_BROWSER_PAGE_DIALOG_ANSWER_CHANNEL,
    INNER_BROWSER_OPEN_URL_CHANNEL,
    INNER_BROWSER_OPENED_CHANNEL,
    INNER_BROWSER_SETTINGS_FILE,
    INNER_BROWSER_SYNC_TARGET_CHANNEL,
    INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL,
    INNER_BROWSER_TOGGLE_ENLARGE_WINDOW_CHANNEL,
    SYSTEM_HOME_DIRECTORY,
} from './constants.mjs';
import { createInnerBrowserAutomation } from './automation.mjs';
import { WindowManager } from './window-manager.mjs';
import { InnerBrowserSso } from './sso.mjs';
import { browserDisplayError } from './display-state.mjs';

const log = console;
const __dirname = dirname(fileURLToPath(import.meta.url));
export class BrowserWindowManager {
    executionBoundary = null;
    uiZoomFactor = 1;
    // 最近创建或操作的会话浏览器。
    activeWindowId = null;
    // 当前 MobileWork 主窗口；接管时原生 view 挂载到这里。
    mainWindow;
    // 人工接管结束后的业务回调。
    noticeManualOver;
    // 由主应用注入的会话侧栏打开函数。
    openBrowserHandler;

    // 经浏览器 IPC 门面授权的注册入口；首次装配后复用，不随主窗口重建替换。
    innerBrowserIpcMain;
    // IPC 是进程级入口，只注册一次。
    ipcInitialized = false;
    // windowId 使用会话 id，确保关闭/接管/自动化命令不会误作用到其它会话。
    windowManagerMap = new Map();
    // 当前原生视图展示绑定；null 表示主窗口没有持有展示绑定。
    presentationOwner = null;
    // 展示操作的串行队列尾部，协调挂载、迁移与后台宿主准备的执行顺序。
    presentationOperation = Promise.resolve();
    // 全部会话共用的空闲扫描定时器；首次创建浏览器时启动，管理器销毁时清除。
    idleTimer = null;
    // 是否已有扫描正在排队或执行；任务结束后重置，避免展示队列中积压重复扫描。
    idleSweepQueued = false;
    // 当前主窗口显隐事件的清理函数；重绑或销毁时调用，避免重复续期和持有旧窗口。
    removeIdleWindowListeners = () => {};
    // 内置浏览器单点登录服务，负责系统匹配、凭据请求和单点地址生成。
    innerBrowserSso = new InnerBrowserSso();
    /** 初始化进程级浏览器注册表，窗口和 IPC 仍由 createWindow 装配。
     * 无入参。
     */
    constructor() {
        this.mainWindow = null;
        // 未注入业务回调前使用空函数，结束接管路径无需额外判空。
        this.noticeManualOver = (id) => { };
        this.openBrowserHandler = null;
        // 内置浏览器工具执行器，复用当前管理器的会话定位与截图能力。
        // 此处只装配依赖；工具请求到达后才定位网页，不在构造阶段执行浏览器操作。
        this.automation = createInnerBrowserAutomation({
            captureExecutionGuard: () => {
                const boundary = this.executionBoundary;
                const identity = boundary?.capture();
                return () => boundary?.assertCurrent(identity);
            },
            resolveWindowManager: (sessionId) => this.windowManagerMap.get(sessionId),
            // 按可信会话解析本次工具操作固定的网页。
            resolveActivePage: (sessionId) => this.resolveActivePage(sessionId),
            // 按当前页面或文件选择器状态选择截图对象，并保留目标有效性检查。
            captureScreenshot: (manager, contents, assertActive) => manager.captureCurrentViewport(contents, assertActive),
        });
    }
    setUiZoomFactor(factor) {
        this.uiZoomFactor = factor;
        for (const windowManager of this.windowManagerMap.values()) {
            this.applyUiZoomFactor(windowManager);
        }
    }
    applyUiZoomFactor(windowManager) {
        const contents = windowManager.view?.webContents;
        if (contents && !contents.isDestroyed()) contents.setZoomFactor(this.uiZoomFactor);
    }
    /** 从现有展示绑定及主窗口状态派生前台保护，不另存前台标记。
     * @param manager 待判断的会话浏览器实例。
     */
    isForeground(manager) {
        const main = this.mainWindow;
        // 临时遮挡原生视图不撤销展示归属，因此不使用绑定的 visible 字段。
        return this.presentationOwner?.manager === manager && Boolean(main) &&
            !main.isDestroyed() && main.isVisible() && !main.isMinimized();
    }
    /** 绑定主窗口显隐事件，并启动唯一的空闲到期扫描器。
     * @param mainWindow 当前承载浏览器展示的主窗口。
     */
    startIdleTracking(mainWindow) {
        this.removeIdleWindowListeners();
        const synchronize = () => {
            const manager = this.presentationOwner?.manager;
            if (!manager) return;
            // 隐藏时从此刻重新计时；恢复展示时立即恢复前台保护。
            manager.recordActivity();
            manager.isIdleExpired(this.isForeground(manager), performance.now(), BROWSER_IDLE_TIMEOUT_MS);
        };
        const events = ['show', 'hide', 'minimize', 'restore'];
        for (const name of events) mainWindow.on(name, synchronize);
        this.removeIdleWindowListeners = () => {
            for (const name of events) mainWindow.removeListener(name, synchronize);
        };
        if (!this.idleTimer) {
            // 这里只检查内存中的时间戳和保护状态，不轮询网页或发送 CDP 命令。
            this.idleTimer = setInterval(() => { void this.closeIdleBrowsers(); }, BROWSER_IDLE_CHECK_INTERVAL_MS);
            this.idleTimer.unref();
        }
    }
    /** 在展示队列中复核并关闭到期实例，避免与前后台交接并发销毁。
     * 无入参。
     */
    closeIdleBrowsers() {
        if (this.idleSweepQueued) return this.presentationOperation;
        this.idleSweepQueued = true;
        const operation = this.presentationOperation.then(() => {
            // 使用执行时的最新状态；排队期间的活动或恢复前台可取消本次关闭。
            for (const [windowId, manager] of this.windowManagerMap) {
                try {
                    const protectedNow = this.isForeground(manager) || manager.hasActiveDownload();
                    if (!manager.isIdleExpired(protectedNow, performance.now(), BROWSER_IDLE_TIMEOUT_MS)) continue;
                    // 最终核验到注销实例之间不等待异步操作，防止续期后仍被关闭。
                    if (!this.deleteView(windowId, manager)) continue;
                    const main = this.mainWindow;
                    if (main && !main.isDestroyed()) main.webContents.send(INNER_BROWSER_CLOSE_PANEL_CHANNEL, windowId);
                } catch (error) {
                    log.error('[InnerBrowser] 空闲回收失败:', error);
                }
            }
        });
        this.presentationOperation = operation.finally(() => { this.idleSweepQueued = false; });
        return this.presentationOperation;
    }
    /** 读取进程级下载目录设置；无文件与无效目录都回到安全默认值。
     * 无入参。
     */
    getDownloadSettings() {
        let downloadDirectory = null;
        let downloadDirectoryEnabled = false;
        try {
            const settingsPath = join(app.getPath('userData'), INNER_BROWSER_SETTINGS_FILE);
            // 设置文件属于进程级 userData，所有浏览器会话读取同一份配置。
            const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
            // 开关与路径分别读取：关闭固定目录时仍保留路径，供下次启用时复用。
            if (typeof settings.downloadDirectoryEnabled === 'boolean') {
                downloadDirectoryEnabled = settings.downloadDirectoryEnabled;
            }
            // 已删除或非目录的历史路径不进入运行时。
            if (typeof settings.downloadDirectory === 'string' &&
                isAbsolute(settings.downloadDirectory) && existsSync(settings.downloadDirectory) &&
                statSync(settings.downloadDirectory).isDirectory()) {
                downloadDirectory = settings.downloadDirectory;
            }
        }
        catch (error) {
            // 首次启动尚无设置文件是正常情况；解析失败或其他读盘异常需要留下日志。
            if (error?.code !== 'ENOENT') {
                log.error('[InnerBrowser] Failed to read download settings:', error);
            }
        }
        // 未配置或历史目录失效时，使用操作系统提供的下载目录。
        downloadDirectory ??= app.getPath('downloads');
        // downloadDirectory 是最终保存路径；downloadDirectoryEnabled 决定运行时是否直接使用它。
        return { downloadDirectory, downloadDirectoryEnabled };
    }
    /** 先写同目录临时文件再 rename，避免进程中断留下半份 JSON。
     * @param downloadDirectory 下载文件的目标目录；null 表示让用户选择。
     * @param downloadDirectoryEnabled 是否启用固定下载目录。
     */
    saveDownloadSettings(downloadDirectory, downloadDirectoryEnabled) {
        const settingsPath = join(app.getPath('userData'), INNER_BROWSER_SETTINGS_FILE);
        // pid 进入临时文件名，降低多进程残留文件互相覆盖的风险。
        const temporaryPath = `${settingsPath}.${process.pid}.tmp`;
        if (downloadDirectory) {
            // recursive 允许创建尚不存在的多级下载目录。
            mkdirSync(downloadDirectory, { recursive: true });
        }
        try {
            // 路径与启用开关分别持久化，关闭开关不会丢失用户选择的路径。
            const settings = { downloadDirectory, downloadDirectoryEnabled };
            writeFileSync(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
            // 同目录 rename 保证读方只看到旧文件或完整新文件。
            renameSync(temporaryPath, settingsPath);
        }
        catch (error) {
            // 写入或替换失败时清理临时文件，保留原设置文件不动。
            // force 允许临时文件尚未写出或已经消失，避免清理覆盖原始异常。
            rmSync(temporaryPath, { force: true });
            throw error;
        }
    }
    /** 按会话创建或复用 WindowManager，并应用全局下载设置。
     * @param windowId 所属会话的浏览器标识。
     * @param initialUrl 首次创建时要加载的地址，默认使用空白页。
     */
    createBrowser(windowId, initialUrl) {
        const existing = this.windowManagerMap.get(windowId);
        if (existing) {
            // 同一会话复用原窗口，保留网页登录态、tab 和下载状态。
            this.activeWindowId = windowId;
            existing.recordActivity();
            return existing;
        }
        if (!this.mainWindow) {
            return null;
        }
        // 捕获创建时主窗口边界，作为首次接管的默认位置。
        const windowManager = new WindowManager(
            windowId,
            this.mainWindow.getBounds(),
            initialUrl,
            (closedWindowManager) => {
                // 回调携带创建时的实例；同一会话重建后，旧宿主关闭不能删除新浏览器。
                if (!this.deleteView(windowId, closedWindowManager)) {
                    return;
                }
                if (this.mainWindow && !this.mainWindow.isDestroyed()) {
                    this.mainWindow.webContents.send(INNER_BROWSER_CLOSE_PANEL_CHANNEL, windowId);
                }
            },
            state => {
                if (this.mainWindow && !this.mainWindow.isDestroyed()) {
                    this.mainWindow.webContents.send(INNER_BROWSER_DISPLAY_STATE_CHANNEL, state);
                }
            },
        );
        this.applyUiZoomFactor(windowManager);
        const { downloadDirectory, downloadDirectoryEnabled } = this.getDownloadSettings();
        // 关闭询问时使用有效用户目录或系统下载目录，开启询问时传 null。
        windowManager.setDownloadDirectory(downloadDirectoryEnabled ? downloadDirectory : null);
        this.windowManagerMap.set(windowId, windowManager);
        //设置活跃的窗口
        this.activeWindowId = windowId;
        return windowManager;
    }
    /** 补齐缺省协议，并把内置浏览器导航限制为 HTTP(S)。
     * @param value 调用方提交的地址或消息内容，由当前入口按协议校验。
     */
    normalizeInnerBrowserUrl(value) {
        const raw = typeof value === 'string' ? value.trim() : '';
        if (!raw) {
            throw new Error('URL is required');
        }
        const candidate = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`;
        // 先由 URL 解析器校验格式，再检查协议；已有协议不重写，非法协议直接拒绝。
        const url = new URL(candidate);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            throw new Error(`Unsupported browser URL protocol: ${url.protocol}`);
        }
        return url.href;
    }
    /** 在指定会话中打开 URL，可选择复用当前页签，否则新建页签或浏览器。
     * @param windowId 所属会话的浏览器标识。
     * @param value 调用方提交的地址或消息内容，由当前入口按协议校验。
     * @param sameTab 是否在当前活动页签打开，默认新建页签。
     */
    async openUrl(windowId, value, sameTab = false) {
        const boundary = this.executionBoundary;
        const identity = boundary?.capture();
        // 返回结构中 ok 表示是否已受理打开；error 仅在失败时提供原因。
        const normalizedWindowId = typeof windowId === 'string' ? windowId.trim() : '';
        if (!normalizedWindowId) {
            return { ok: false, error: 'Window id is required' };
        }
        try {
            const url = this.normalizeInnerBrowserUrl(value);
            const windowManager = this.windowManagerMap.get(normalizedWindowId);
            if (windowManager) {
                const accepted = await windowManager.requestTabCommand({ type: sameTab ? 'navigate' : 'create', url });
                boundary?.assertCurrent(identity);
                if (this.windowManagerMap.get(normalizedWindowId) !== windowManager) return { ok: false, error: '原浏览器已关闭。' };
                if (accepted === false) return { ok: false, error: '当前页签尚未就绪。' };
                this.activeWindowId = normalizedWindowId;
            }
            else if (!this.createBrowser(normalizedWindowId, url)) {
                return { ok: false, error: 'Main window is unavailable' };
            }
            // 标签创建命令成功或浏览器实例创建后才展开侧栏；这里不等待网页加载完成。
            if (this.mainWindow && !this.mainWindow.isDestroyed()) {
                this.mainWindow.webContents.send(INNER_BROWSER_OPENED_CHANNEL, normalizedWindowId);
            }
            // windowId 是实际打开的会话；url 是受理的目标地址，不保证网页已加载完成。
            return { ok: true, windowId: normalizedWindowId, url };
        }
        catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    }
    /** 可单点的业务地址自动单点，其余地址直接打开并返回原因。
     * @param windowId 所属会话的浏览器标识。
     * @param value 调用方提交的地址或消息内容，由当前入口按协议校验。
     * @param sameTab 是否在当前活动页签打开，普通地址与单点地址使用相同选择。
     */
    async openUrlWithSso(windowId, value, sameTab = false) {
        const boundary = this.executionBoundary;
        const identity = boundary?.capture();
        const assertCurrent = () => boundary?.assertCurrent(identity);
        // ok/error 沿用打开结果语义；成功时 sso 补充是否使用单点及未使用的原因。
        const id = typeof windowId === 'string' ? windowId.trim() : '';
        if (!id) return { ok: false, error: 'Window id is required' };
        if (typeof sameTab !== 'boolean') return { ok: false, error: 'sameTab 必须为布尔值。' };

        let url;
        try {
            url = this.normalizeInnerBrowserUrl(value);
        } catch {
            return { ok: false, error: '请输入有效的 HTTP 或 HTTPS 地址。' };
        }

        // 单点接口等待也属于在途操作，保护已有实例直到导航或降级导航完成。
        const finish = this.windowManagerMap.get(id)?.beginActivity();
        try {
            /** 直接打开原地址，并附上跳过或降级单点登录的具体原因。
             * @param reasonCode 跳过单点登录、改用原地址导航的原因码。
             * @param message 面向调用方的结果或错误说明。
             */
            const openDirectly = async (reasonCode, message) => {
                assertCurrent();
                const opened = await this.openUrl(id, url, sameTab);
                if (!opened.ok) return opened;
                // sso.used=false 表示直接访问；reasonCode 为稳定原因码；message 为原因说明。
                return { ...opened, sso: { used: false, reasonCode, message } };
            };
            const matched = await this.innerBrowserSso.matchSystemUrl(url)
                .catch(() => ({
                    // 匹配服务失败，允许后续按普通地址打开。
                    ok: false,
                    // 单点系统列表不可用的稳定错误码。
                    errorCode: 'inner_browser_sso_systems_unavailable',
                    // 获取列表失败的说明，用于直接访问结果中的单点提示。
                    error: '无法获取单点登录系统列表。',
                }));
            assertCurrent();
            if (!matched.ok) {
                // 无法匹配或获取系统列表不阻断普通浏览，统一返回未使用单点的原因。
                return await openDirectly(matched.errorCode, matched.error);
            }

            let openingStarted = false;
            // url 为原业务地址；生成的单点地址仅交给回调执行导航。
            const result = await this.navigateSsoByUrl({ url }, async (address) => {
                assertCurrent();
                // 在实际打开前标记已进入导航阶段，区分“生成地址失败”和“打开地址失败”。
                openingStarted = true;
                const opened = await this.openUrl(id, address, sameTab);
                if (!opened.ok) throw new Error('单点地址打开失败。');
            }).catch(() => ({ ok: false }));
            assertCurrent();

            if (result.ok) {
                // 返回原业务地址，不把带单点凭据的最终地址暴露给调用方。
                // windowId 为打开的会话；url 保留原业务地址；sso.used=true 表示已使用单点。
                return { ok: true, windowId: id, url, sso: { used: true } };
            }
            if (openingStarted) {
                // 已尝试打开单点地址时不再新建普通标签，避免失败重试造成重复导航。
                return { ok: false, error: '单点地址打开失败。' };
            }
            return await openDirectly('inner_browser_sso_generate_failed',
                '获取单点登录地址失败，已直接访问原地址。');
        } finally { finish?.(); }
    }
    /** 返回单点系统列表，内部接口细节留在 sso.mjs。
     * 参数对象：forceRefresh 指定是否绕过系统列表缓存，默认为 false。
     */
    listSsoSystems({ forceRefresh = false } = {}) {
        // forceRefresh 透传到单点服务，决定是否绕过现有系统列表缓存。
        return this.innerBrowserSso.listSystems({ forceRefresh });
    }
    /** 通过宿主注入的打开能力执行单点，返回值不含地址。
     * @param rawInput 调用方提交的单点登录请求，包含系统或会话标识。
     * @param openBrowserUrl 校验成功后在指定会话中打开最终地址的回调。
     */
    openSsoSystem(rawInput, openBrowserUrl) {
        return this.innerBrowserSso.openSystem(rawInput, openBrowserUrl);
    }
    /** 通过当前 CDP target 导航单点地址，返回值不含生成后的地址。
     * @param rawInput 调用方提交的单点登录请求，包含系统或会话标识。
     * @param navigate 在当前已固定网页中执行实际导航的回调。
     */
    navigateSsoByUrl(rawInput, navigate) {
        return this.innerBrowserSso.navigateByUrl(rawInput, navigate);
    }
    /** 匹配业务地址对应的单点系统，供 CDP 入口复用同一单点服务。
     * @param url 已由调用入口校验的目标业务地址。
     */
    matchSsoUrl(url) {
        return this.innerBrowserSso.matchSystemUrl(url);
    }
    /** 只允许 browser.html renderer 操作自己所属的 WindowManager。
     * @param senderId 发出 IPC 请求的 webContents 标识。
     */
    findWindowManagerBySenderId(senderId) {
        return Array.from(this.windowManagerMap.values()).find(item =>
            item.ownsShellSender(senderId));
    }
    /** 显式会话 id 优先，空值沿用最近活动会话。
     * @param windowId 所属会话的浏览器标识。
     */
    resolveTargetWindowId(windowId) {
        const normalizedWindowId = typeof windowId === 'string' ? windowId.trim() : '';
        return normalizedWindowId || this.activeWindowId;
    }
    /** 通知主窗口展开指定会话的浏览器侧栏。
     * @param windowId 所属会话的浏览器标识。
     */
    showBrowserPanel(windowId) {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send(INNER_BROWSER_OPENED_CHANNEL, windowId);
        }
    }
    /** 注册 browser.html renderer 使用的 IPC；涉及文件系统的入口都校验 sender 所属 view。
     * 无入参。
     */
    setIpc() {
        this.innerBrowserIpcMain.handle(INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL, async (event, request) => {
            const manager = this.findWindowManagerBySenderId(event.sender.id);
            if (!manager) {
                throw browserDisplayError('unauthorized', '无法信任此站点证书。');
            }
            return manager.trustCertificate(event, request);
        });
        // 调用顺序保持原注册顺序，避免同名 channel 的覆盖关系发生变化。
        this.registerDownloadIpc();
        this.registerFileChooserIpc();
        this.registerTargetIpc();
        this.registerTakeoverIpc();
        this.registerDisplayIpc();
    }
    /** 只允许主窗口或该会话外壳访问展示状态，拒绝子框架请求。
     * @param event 本次 Electron 事件，包含发送方或事件取消能力。
     * @param windowId 所属会话的浏览器标识。
     */
    getDisplayManager(event, windowId) {
        // 主窗口可指定会话；浏览器外壳只能从 sender 反查自身，不能凭传入 id 越权。
        const manager = event.sender === this.mainWindow?.webContents
            ? this.windowManagerMap.get(windowId)
            : this.findWindowManagerBySenderId(event.sender.id);
        if (!manager || !manager.belongsToSession(windowId) || event.senderFrame !== event.sender.mainFrame) {
            throw browserDisplayError('unauthorized', '无法操作此任务的浏览器。');
        }
        return manager;
    }
    /** 注册展示握手、输入确认及串行的原生视图挂载入口。
     * 无入参。
     */
    registerDisplayIpc() {
        // 各响应的 ok 表示请求已处理（包含忽略旧请求）；state 为展示快照，presented 表示是否已提交展示。
        this.innerBrowserIpcMain.handle(INNER_BROWSER_STARTUP_READY_CHANNEL, (event, windowId) => {
            const manager = this.findWindowManagerBySenderId(event.sender.id);
            if (!manager || !manager.belongsToSession(windowId) || event.senderFrame !== event.sender.mainFrame) {
                throw browserDisplayError('unauthorized', '仅浏览器外壳可确认启动。');
            }
            manager.markStartupReady();
        });
        this.innerBrowserIpcMain.handle(INNER_BROWSER_DISPLAY_STATE_CHANNEL, (event, windowId) => {
            return { ok: true, state: this.getDisplayManager(event, windowId).describeBrowser().state };
        });
        this.innerBrowserIpcMain.handle(INNER_BROWSER_GET_ZOOM_FACTOR_CHANNEL, (event, tabId) => {
            const manager = this.findWindowManagerBySenderId(event.sender.id);
            if (!manager || event.senderFrame !== event.sender.mainFrame || !Number.isSafeInteger(tabId)) {
                throw browserDisplayError('unauthorized', '无法读取此任务的网页缩放比例。');
            }
            return manager.getZoomFactor(tabId);
        });
        this.innerBrowserIpcMain.handle(INNER_BROWSER_ACK_INTERACTION_CHANNEL, (event, { instanceId, revision }) => {
            const manager = this.findWindowManagerBySenderId(event.sender.id);
            if (!manager) throw browserDisplayError('unauthorized', '仅浏览器外壳可确认输入状态。');
            manager.acknowledgeInteraction(instanceId, revision, this.mainWindow,
                this.presentationOwner?.manager === manager && this.presentationOwner.visible,
                this.presentationOperation);
            return { ok: true };
        });
        this.innerBrowserIpcMain.handle(INNER_BROWSER_BEGIN_TAKEOVER_CHANNEL, async (event, { windowId, expectedRevision }) => {
            const manager = this.getDisplayManager(event, windowId);
            return manager.requestManualTakeover(expectedRevision);
        });
        this.innerBrowserIpcMain.handle(INNER_BROWSER_SYNC_PRESENTATION_CHANNEL, async (event, request) => {
            // 可信的新展示请求先续期，避免排在它前面的到期扫描抢先关闭该实例。
            const requestedManager = this.windowManagerMap.get(request.windowId);
            if (event.sender.id === this.mainWindow?.webContents.id &&
                requestedManager?.matchesDisplayInstance(request.instanceId) && request.visible === true &&
                !request.release && this.presentationOwner?.manager !== requestedManager) {
                requestedManager.recordActivity();
            }
            // 同一原生视图的挂载请求串行处理，防止旧区域覆盖后到达的展示绑定。
            const operation = this.presentationOperation.then(async () => {
                if (event.sender.id !== this.mainWindow?.webContents.id) throw browserDisplayError('unauthorized', '仅主窗口可同步浏览器区域。');
                const manager = this.windowManagerMap.get(request.windowId);
                // 会话关闭或重建后到达的旧实例请求直接忽略，不影响同 id 的新实例。
                if (!manager || !manager.matchesDisplayInstance(request.instanceId)) return { ok: true };
                if (typeof request.bindingId !== 'string' || typeof request.visible !== 'boolean' ||
                    typeof request.release !== 'boolean' ||
                    (request.fitWidth !== undefined && typeof request.fitWidth !== 'boolean')) {
                    throw new TypeError('无效的浏览器显示参数');
                }
                // 绑定释放后永久作废，延迟到达的布局同步不能重新取得视图。
                if (manager.isPresentationRetired(request.bindingId)) return { ok: true };
                if (request.release) {
                    const ownsPresentation = this.presentationOwner?.bindingId === request.bindingId;
                    await manager.releasePresentation(request.bindingId, this.mainWindow, ownsPresentation);
                    if (ownsPresentation) {
                        this.presentationOwner = null;
                        // 退出展示后计满新的三十分钟，不沿用前台期间的旧时间戳。
                        manager.recordActivity();
                    }
                    return { ok: true };
                }
                if (!request.visible) {
                    // 临时遮挡仅隐藏当前绑定，不迁移宿主、不释放绑定，也不结束人工接管。
                    if (this.presentationOwner?.bindingId === request.bindingId) {
                        this.presentationOwner.visible = false;
                        manager.syncTakeoverPresentation(this.mainWindow, false);
                    }
                    return { ok: true };
                }
                const bounds = request.bounds;
                if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger) ||
                    bounds.width <= 0 || bounds.height <= 0) throw new TypeError('无效的浏览器区域');
                // 由会话对象完成快照应用和输入握手；进程管理器只协调展示绑定的所有权。
                await manager.preparePresentation(request.startup);
                // 预备请求只同步启动快照；commit 到达前不挂载、不抢焦点、不启动导航。
                if (request.startup && !request.startup.commit) return {ok: true, presented: false};
                // await 期间绑定可能被释放或状态机已销毁，不能继续使用等待前的判断。
                if (!manager.canPresent(request.bindingId)) return { ok: true };
                if (this.presentationOwner && this.presentationOwner.bindingId !== request.bindingId) {
                    // 替换绑定先退休旧绑定；跨会话展示时还需将旧视图移回后台宿主。
                    this.presentationOwner.manager.retirePresentation(this.presentationOwner.bindingId);
                    if (this.presentationOwner.manager !== manager) {
                        await this.presentationOwner.manager.suspendTakeover(this.mainWindow);
                        // 跨会话交接完成，旧实例从进入后台的时刻重新计时。
                        this.presentationOwner.manager.recordActivity();
                    }
                }
                this.presentationOwner = {
                    // 持有本次原生视图的会话实例。
                    manager,
                    // 渲染层本次挂载的唯一绑定标识，用于拒绝旧界面的迟到请求。
                    bindingId: request.bindingId,
                    // 当前绑定是否请求显示；挂载完成后才置为 true。
                    visible: false
                };
                // attach 阶段保持隐藏；宿主迁移和尺寸更新完成后才将本次绑定标为可见。
                await manager.mountPresentation(this.mainWindow, bounds, request.fitWidth);
                this.presentationOwner.visible = true;
                manager.syncTakeoverPresentation(this.mainWindow, true, bounds);
                // 普通布局同步没有启动交接，保留原先仅启动请求才等待导航提交的顺序。
                if (request.startup) await manager.completeStartup(request.startup);
                return { ok: true, presented: true };
            });
            // 队列尾部吸收失败，让后续请求仍能执行；当前请求仍返回原 operation 抛出错误。
            this.presentationOperation = operation.then(() => {}, () => {});
            return operation;
        });
    }
    /** 注册下载取消、目录读取和目录设置入口。
     * 无入参。
     */
    registerDownloadIpc() {
        // 各响应的 ok 表示操作是否成功；error 在授权、目录、任务或保存失败时说明原因。
        // 下载取消必须由持有该下载的 browser.html 发起。
        this.innerBrowserIpcMain.handle(INNER_BROWSER_DOWNLOAD_CANCEL_CHANNEL, (event, downloadId) => {
            // sender 必须是持有 browser.html 的外层 view，不能由普通 renderer 代取消。
            const windowManager = this.findWindowManagerBySenderId(event.sender.id);
            if (!windowManager || typeof downloadId !== 'string' || !downloadId) {
                return false;
            }
            return windowManager.cancelDownload(downloadId);
        });
        // get/select/select-once/set-enabled 共用一个入口，持久设置会同步到所有会话。
        this.innerBrowserIpcMain.handle(INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL, async (event, request) => {
            // 以 event.sender 反查所属会话，不接受 renderer 自报 windowId。
            const windowManager = this.findWindowManagerBySenderId(event.sender.id);
            if (!windowManager) {
                return { ok: false, error: 'Browser renderer is not authorized' };
            }
            if (request?.action === 'get') {
                // 每次从磁盘读取，确保多个已打开 browser.html 看到同一最新设置。
                const { downloadDirectory, downloadDirectoryEnabled } = this.getDownloadSettings();
                return {
                    // 下载设置读取成功。
                    ok: true,
                    // 有效用户目录；未配置或历史目录失效时返回系统下载目录。
                    path: downloadDirectory,
                    // 是否使用固定目录；关闭时仍返回保留的路径。
                    enabled: downloadDirectoryEnabled,
                };
            }
            const downloadDirectory = typeof request?.path === 'string' ? request.path.trim() : '';
            // 目录选择只接受已存在的绝对目录，禁止相对路径逃逸到主进程工作目录。
            if ((request?.action === 'select' || request?.action === 'select-once') &&
                (!isAbsolute(downloadDirectory) || !existsSync(downloadDirectory) ||
                    !statSync(downloadDirectory).isDirectory())) {
                return { ok: false, error: 'Download directory is invalid' };
            }
            if (request?.action === 'select-once') {
                try {
                    // 单次选择只恢复对应暂停下载，不修改持久设置。
                    if (typeof request.downloadId !== 'string' || !request.downloadId ||
                        !windowManager.resumeDownload(request.downloadId, downloadDirectory)) {
                        return { ok: false, error: 'Pending download is unavailable' };
                    }
                    const { downloadDirectoryEnabled } = this.getDownloadSettings();
                    // ok 表示已恢复本次下载；path 是本次选择；enabled 仍反映全局固定目录开关。
                    return { ok: true, path: downloadDirectory, enabled: downloadDirectoryEnabled };
                }
                catch (error) {
                    log.error('[InnerBrowser] Failed to resume download:', error);
                    return { ok: false, error: error instanceof Error ? error.message : String(error) };
                }
            }
            if (request?.action !== 'select' && request?.action !== 'set-enabled') {
                return { ok: false, error: 'Unsupported download directory action' };
            }
            const settings = this.getDownloadSettings();
            // set-enabled 只改开关并沿用已保存路径；select 只更新路径，保留当前开关状态。
            const selectedDownloadDirectory = request.action === 'select'
                ? downloadDirectory
                : settings.downloadDirectory;
            const downloadDirectoryEnabled = request.action === 'select'
                ? settings.downloadDirectoryEnabled
                : request.enabled;
            try {
                if (typeof downloadDirectoryEnabled !== 'boolean') {
                    return { ok: false, error: 'Download directory enabled state is invalid' };
                }
                this.saveDownloadSettings(selectedDownloadDirectory, downloadDirectoryEnabled);
                // 先持久化成功再更新运行时，避免保存失败后各会话使用尚未落盘的新设置。
                // 设置是进程级事实，立即同步到所有已存在的 Electron session。
                for (const windowManager of this.windowManagerMap.values()) {
                    windowManager.setDownloadDirectory(downloadDirectoryEnabled ? selectedDownloadDirectory : null);
                }
                return {
                    // 下载设置已落盘并同步给全部会话浏览器。
                    ok: true,
                    // 最新保存的目录，关闭固定目录时仍保留。
                    path: selectedDownloadDirectory,
                    // 最新固定目录开关，决定各会话是否直接使用该路径。
                    enabled: downloadDirectoryEnabled,
                };
            }
            catch (error) {
                log.error('[InnerBrowser] Failed to save download settings:', error);
                return { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
        });
    }
    /** 注册文件枚举以及网页 file input 的确认和取消入口。
     * 无入参。
     */
    registerFileChooserIpc() {
        // 响应的 ok 表示操作是否成功；error 在授权、路径、磁盘或网页操作失败时说明原因。
        // 文件列表和 input 确认都在主进程执行，renderer 不直接访问 Node 文件系统。
        this.innerBrowserIpcMain.handle(INNER_BROWSER_FILE_CHOOSER_CHANNEL, async (event, request) => {
            // 文件系统和 CDP 操作仅允许 browser.html 外层 view 调用。
            const windowManager = this.findWindowManagerBySenderId(event.sender.id);
            if (!windowManager) {
                return { ok: false, error: 'Browser renderer is not authorized' };
            }
            // 文件枚举和上传确认可能等待磁盘或网页响应，统一保护到请求结束。
            const finish = windowManager.beginActivity();
            try {
                if (request?.action === 'list') {
                    // list 只枚举目录，不需要网页节点；select/cancel 才校验原 file input 的归属。
                    // 空路径代表打开默认首页，使用真实 OS 用户目录而非进程 HOME。
                    const requestedDirectory = request.path?.trim() || SYSTEM_HOME_DIRECTORY;
                    if (!isAbsolute(requestedDirectory)) {
                        return { ok: false, error: 'Directory path must be absolute' };
                    }
                    // 规范化本次请求的路径，确保父目录与根目录判断正确。
                    const directory = resolve(requestedDirectory);
                    const locationPaths = [];
                    const locationPathKeys = new Set();
                    const normalizeLocationKey = (path) => {
                        const trimmed = path.replace(/[\\/]+$/, '');
                        return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
                    };
                    const appendLocationPath = (path) => {
                        if (!path || !existsSync(path)) return false;
                        const key = normalizeLocationKey(path);
                        if (locationPathKeys.has(key)) return true;
                        locationPathKeys.add(key);
                        locationPaths.push(path);
                        return true;
                    };
                    appendLocationPath(SYSTEM_HOME_DIRECTORY);
                    // 同时收集 Electron 已知目录和常见目录名，兼容系统目录重定向失败。
                    /** @satisfies {Array<[Parameters<typeof app.getPath>[0], string]>} */
                    const knownDirectories = [
                        ['desktop', 'Desktop'],
                        ['documents', 'Documents'],
                        ['downloads', 'Downloads'],
                    ];
                    for (const [name, directoryName] of knownDirectories) {
                        let added = false;
                        try {
                            added = appendLocationPath(app.getPath(name));
                        }
                        catch { }
                        if (!added) appendLocationPath(join(SYSTEM_HOME_DIRECTORY, directoryName));
                    }
                    // Windows 增加存在的盘符，其他平台增加根目录。
                    // length=26 枚举 A 到 Z 的候选盘符，实际仅保留存在的位置。
                    for (const path of process.platform === 'win32'
                        ? Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`)
                        : ['/']) {
                        appendLocationPath(path);
                    }
                    const fileEntry = (path, name = basename(path)) => {
                        try {
                            const stats = statSync(path);
                            return {
                                // 选择器显示名；盘符和根目录可使用完整路径。
                                name,
                                // 条目绝对路径，供进入目录或确认上传使用。
                                path,
                                // 决定条目能否继续浏览，并用于目录优先排序。
                                isDirectory: stats.isDirectory(),
                                // 文件字节数；目录不展示大小。
                                size: stats.isDirectory() ? undefined : stats.size,
                                // 最后修改时间，单位为 Unix 毫秒。
                                modifiedAt: stats.mtimeMs,
                            };
                        }
                        catch {
                            return null;
                        }
                    };
                    const locations = locationPaths
                        .map(path => fileEntry(path, dirname(path) === path ? path : basename(path)))
                        .filter(entry => entry?.isDirectory);
                    // 目录优先排序，保持选择器的浏览行为与系统文件对话框一致。
                    // withFileTypes 返回目录条目对象，直接读取名称后再查询文件属性。
                    const entries = (await readdir(directory, { withFileTypes: true }))
                        .map(entry => fileEntry(join(directory, entry.name), entry.name))
                        .filter(entry => entry)
                        .sort((left, right) => Number(right.isDirectory) - Number(left.isDirectory) ||
                            left.name.localeCompare(right.name));
                    // path 为当前目录；parentPath 为上级；entries 为排序后的条目；locations 为可用快捷目录。
                    return { ok: true, path: directory, parentPath: dirname(directory), entries, locations };
                }
                return await windowManager.completeFileChooser(event, request);
            }
            catch (error) {
                log.error('[InnerBrowser] File chooser action failed:', error);
                return { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
            finally { finish(); }
        });
    }
    /** 注册 tab target、工具导航和媒体源入口。
     * 无入参。
     */
    registerTargetIpc() {
        this.innerBrowserIpcMain.on(INNER_BROWSER_SYNC_TARGET_CHANNEL, (event, { windowId, tabId, webContentsId }) => {
            const windowManager = this.findWindowManagerBySenderId(event.sender.id);
            if (!windowManager) return;
            windowManager.syncWebviewTarget(event, windowId, tabId, webContentsId);
        });
        this.innerBrowserIpcMain.handle(INNER_BROWSER_OPEN_URL_CHANNEL, async (event, { windowId, url }) => {
            if (event.senderFrame !== event.sender.mainFrame) {
                throw browserDisplayError('unauthorized', '无法操作此任务的浏览器。');
            }
            if (event.sender !== this.mainWindow?.webContents) {
                // 外壳发起导航时必须通过自身会话校验；只有主窗口可以调度其他会话。
                this.getDisplayManager(event, windowId);
            }
            // 统一复用 openUrl 的会话查找与 URL 白名单校验。
            return this.openUrl(windowId, url);
        });
    }
    /** 注册 view 接管、布局、销毁和缓存控制入口。
     * 无入参。
     */
    registerTakeoverIpc() {
        this.innerBrowserIpcMain.handle(INNER_BROWSER_TOGGLE_ENLARGE_WINDOW_CHANNEL, async (event, { windowId, windowStatus }) => {
            log.info("[InnerBrowser] toggle-enlarge-window", windowId, windowStatus);
            // 这里只通知会话 renderer 切换布局；真实 view 边界由 toggle-base-window 更新。
            const windowManager = this.getDisplayManager(event, windowId);
            await windowManager.enlargeWindow(this.mainWindow, windowStatus);
        });
        // 临时显隐与宿主迁移共用通道，但不改变人工接管状态。
        this.innerBrowserIpcMain.handle(INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL, async (event, { windowId, visible, bounds, presentationOnly = false }) => {
            log.info("[InnerBrowser] toggle-base-window", windowId, visible, bounds);
            if (typeof visible !== 'boolean' || typeof presentationOnly !== 'boolean' ||
                (presentationOnly && visible && !bounds) ||
                (bounds && (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger) ||
                    bounds.width <= 0 || bounds.height <= 0))) {
                throw new TypeError('无效的浏览器显隐或边界参数');
            }
            const windowManager = this.getDisplayManager(event, windowId);
            if (presentationOnly) {
                // 弹层等短暂遮挡只改变显示，保留当前输入控制权与挂载关系。
                windowManager.syncTakeoverPresentation(this.mainWindow, visible, bounds);
            }
            else if (visible) {
                await windowManager.startTakeover(this.mainWindow, bounds);
            }
            else {
                await windowManager.suspendTakeover(this.mainWindow);
            }
        });
        // create 具备幂等语义，重复调用仅切换活动会话。
        this.innerBrowserIpcMain.handle(INNER_BROWSER_CREATE_CHANNEL, async (event, windowId) => {
            if (event.sender !== this.mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
                throw browserDisplayError('unauthorized', '仅主窗口可创建浏览器。');
            }
            let windowManager = this.windowManagerMap.get(windowId);
            if (windowManager) {
                this.activeWindowId = windowId;
                windowManager.recordActivity();
                log.info('[InnerBrowser] 浏览器窗口已经存在, ', windowId);
                return windowManager.describeBrowser();
            }
            log.info('[InnerBrowser] 创建浏览器, ', windowId);
            // 新会话才分配独立 WindowManager 和持久 session。
            windowManager = this.createBrowser(windowId);
            if (!windowManager) {
                throw new Error('浏览器窗口创建失败');
            }
            // 新实例先进入启动保护，避免 ACK 回调在界面提交快照前把它搬到后台。
            windowManager.beginUiStartup();
            return windowManager.describeBrowser();
        });

        this.innerBrowserIpcMain.handle(INNER_BROWSER_DELETE_VIEW_CHANNEL, (event, windowId) => {
            this.getDisplayManager(event, windowId);
            this.closeBrowser(windowId);
        });
        // 结束接管保留原生视图，只恢复自动化的输入策略。
        this.innerBrowserIpcMain.handle(INNER_BROWSER_END_TAKEOVER_CHANNEL, async (event, windowId) => {
            log.info('[InnerBrowser] End takeover received');
            const windowManager = this.getDisplayManager(event, windowId);
            await windowManager.endTakeover(this.mainWindow);
            // 业务回调和 renderer 通知都由 noticeManualOver 统一触发。
            this.noticeManualOver(windowId);
            // success 沿用结束接管通道的响应字段，表示控制状态切换已完成。
            return { success: true };
        });
        this.innerBrowserIpcMain.handle(INNER_BROWSER_PAGE_DIALOG_ANSWER_CHANNEL, (event, requestId, accepted) => {
            const windowManager = this.findWindowManagerBySenderId(event.sender.id);
            if (!windowManager || event.senderFrame !== event.sender.mainFrame ||
                typeof requestId !== 'string' || typeof accepted !== 'boolean') {
                throw browserDisplayError('unauthorized', '无法回复此网页提示。');
            }
            windowManager.answerPageDialog(requestId, accepted);
        });
        this.innerBrowserIpcMain.handle(INNER_BROWSER_CLEAR_SESSION_CACHE_CHANNEL, async (event) => {
            const windowManager = this.findWindowManagerBySenderId(event.sender.id);
            if (!windowManager || event.senderFrame !== event.sender.mainFrame) {
                throw browserDisplayError('unauthorized', '无法清理此任务的浏览器缓存。');
            }
            return windowManager.clearSessionCache();
        });
    }
    /** 销毁一个会话的完整浏览器资源，并解除可能挂在主窗口上的原生 view。
     * @param windowId 所属会话的浏览器标识。
     * @param expectedWindowManager 预期被删除的会话对象；指定时避免误删同标识的新实例。
     */
    deleteView(windowId, expectedWindowManager = null) {
        // 只销毁当前会话对应的浏览器视图。
        const windowManager = this.windowManagerMap.get(windowId);
        // 宿主 closed 回调可能晚于同会话重建；有预期实例时必须同时比较对象身份。
        if (!windowManager || (expectedWindowManager && windowManager !== expectedWindowManager)) {
            return false;
        }
        // 先解除注册，避免 destroyView 关闭宿主时触发 closed 回调后重复销毁。
        this.windowManagerMap.delete(windowId);
        if (this.presentationOwner?.manager === windowManager) this.presentationOwner = null;
        if (this.activeWindowId === windowId) {
            // 不自动选择其它会话；下一次明确操作会重新设置 activeWindowId。
            this.activeWindowId = null;
        }
        const mainWindow = this.mainWindow;
        try {
            // 接管中的 view 先从主窗口卸载，再由 WindowManager 完整销毁。
            windowManager.detachFromMainWindow(mainWindow);
        }
        catch (error) {
            log.error('[InnerBrowser] 从主窗口卸载浏览器视图失败:', error);
        }
        finally {
            // 原生父子关系卸载失败也必须继续释放网页、等待器和后台宿主。
            windowManager.destroyView();
        }
        return true;
    }
    // 工具关闭入口：删除浏览器资源后，通知渲染进程关闭对应侧边栏。
    /** 工具侧关闭浏览器后，通知会话 renderer 同步关闭侧栏。
     * @param windowId 所属会话的浏览器标识。
     */
    closeBrowser(windowId) {
        // CDP 未传 id 时关闭最近活动会话，显式 id 始终优先。
        const targetWindowId = this.resolveTargetWindowId(windowId);
        if (!targetWindowId) {
            return { ok: false, error: 'No inner browser is open' };
        }
        if (!this.windowManagerMap.has(targetWindowId)) {
            return { ok: false, error: 'Inner browser is not open for this session' };
        }
        this.deleteView(targetWindowId);
        this.mainWindow?.webContents.send(INNER_BROWSER_CLOSE_PANEL_CHANNEL, targetWindowId);
        // ok 表示浏览器资源已删除；windowId 为本次实际关闭的会话。
        return { ok: true, windowId: targetWindowId };
    }
    /** 判断指定会话是否已有浏览器实例。
     * @param viewId 要操作的会话浏览器标识。
     */
    checkView(viewId) {
        return this.windowManagerMap.has(viewId);
    }
    /** 获取指定会话；未传 id 时回退到最近活动会话。
     * @param windowId 所属会话的浏览器标识。
     */
    getWindowManager(windowId) {
        return this.windowManagerMap.get(windowId || this.activeWindowId);
    }
    /** 按可信会话解析内部五工具使用的活动 guest。
     * @param windowId 所属会话的浏览器标识。
     */
    async resolveActivePage(windowId) {
        // 失败结果中 ok=false，errorCode 供工具识别，error 提供说明；成功结构由会话实例返回。
        try {
            const sessionId = typeof windowId === 'string' ? windowId.trim() : '';
            // 工具必须携带可信会话，不使用 activeWindowId 回退，避免操作其他任务的网页。
            if (!sessionId) {
                return { ok: false, errorCode: 'inner_browser_session_required',
                    error: 'Browser tools require a trusted task session.' };
            }
            const manager = this.windowManagerMap.get(sessionId);
            if (!manager) {
                return { ok: false, errorCode: 'inner_browser_session_not_found',
                    error: 'No Lingxi browser exists for this task. Open the browser first.' };
            }
            manager.recordActivity();
            return await manager.resolveActivePage();
        }
        catch (error) {
            return { ok: false, errorCode: 'inner_browser_operation_failed',
                error: error instanceof Error ? error.message : String(error) };
        }
    }
    /** 跨会话查找 CDP target；tabId 不唯一时返回 null。
     * @param tabId 浏览器外壳分配的标签页标识。
     */
    getTargetByTabId(tabId) {
        // Date.now 生成的 tabId 理论上可跨窗口碰撞；歧义时拒绝暴露 target。
        let target = null;
        for (const windowManager of this.windowManagerMap.values()) {
            for (const contentsId of windowManager.findTabTargets(tabId)) {
                if (target) {
                    // 跨会话 tabId 冲突时拒绝猜测，调用方将视为 target 不存在。
                    return null;
                }
                // windowManager 固定目标所属会话；contentsId 是已登记的网页 webContents 标识。
                target = { windowManager, contentsId };
            }
        }
        return target;
    }
    /** 返回浏览器会话列表，并将活动会话排在首位。
     * 无入参。
     */
    getBrowserIds() {
        return Array.from(this.windowManagerMap.keys()).sort((left, right) => {
            if (left === this.activeWindowId) return -1;
            if (right === this.activeWindowId) return 1;
            return 0;
        });
    }
    /** 注入用户结束接管后的业务回调。
     * @param noticeManualOver 人工接管结束后通知界面的回调。
     */
    setNoticeManualOver(noticeManualOver) {
        this.noticeManualOver = noticeManualOver;
    }
    /** 调用主应用注入的打开处理器，创建对应会话侧栏。
     * 无入参。
     */
    async openBrowser() {
        if (!this.openBrowserHandler) {
            return { ok: false, error: 'Inner browser opener is unavailable' };
        }
        const execution = await this.openBrowserHandler();
        // 注入处理器返回执行包装；成功时只向 CDP 接口暴露内部 result。
        return execution.ok ? execution.result : execution;
    }
    /** 向指定会话同步当前人工接管状态。
     * @param viewId 要操作的会话浏览器标识。
     */
    noticeManual(viewId) {
        log.info('[InnerBrowser] 同步人工接管状态，参数如下, ', viewId);
        if (!this.mainWindow) {
            return { ok: false, error: 'Main window is unavailable' };
        }
        // 扩展接口允许省略会话 id，此时作用于最近活动浏览器。
        const targetViewId = this.resolveTargetWindowId(viewId);
        if (!targetViewId) {
            return { ok: false, error: 'No inner browser is open' };
        }
        const view = this.windowManagerMap.get(targetViewId);
        if (!view) {
            return { ok: false, error: 'Inner browser is not open for this session' };
        }
        const state = view.noticeManual(this.mainWindow);
        // ok 表示同步成功；windowId 为实际会话；takeoverButtonVisible 来自连接策略决定的展示状态。
        return { ok: true, windowId: targetViewId, takeoverButtonVisible: state.takeoverButtonVisible };
    }
    //发生中间过程消息
    /** 向指定会话显示自动化过程消息。
     * @param viewId 要操作的会话浏览器标识。
     * @param value 调用方提交的地址或消息内容，由当前入口按协议校验。
     */
    sendMessage(viewId, value) {
        log.info('[InnerBrowser] 发送中间过程消息，参数如下, ', viewId, value);
        const message = typeof value === 'string' ? value.trim() : '';
        if (!message) {
            return { ok: false, error: 'Message is required' };
        }
        if (!this.mainWindow) {
            return { ok: false, error: 'Main window is unavailable' };
        }
        // 与接管接口保持一致，空 id 回退到最近活动浏览器。
        const targetViewId = this.resolveTargetWindowId(viewId);
        if (!targetViewId) {
            return { ok: false, error: 'No inner browser is open' };
        }
        const view = this.windowManagerMap.get(targetViewId);
        if (!view) {
            return { ok: false, error: 'Inner browser is not open for this session' };
        }
        view.sendMessage(message, this.mainWindow);
        // ok 表示消息已交给会话；windowId 返回实际接收消息的会话标识。
        return { ok: true, windowId: targetViewId };
    }
    /**
     * 壳整页恢复前隐藏所有会话浏览器的接管视图（不销毁浏览器，登录态与标签保留）。
     * 恢复只重建渲染层，原生 WebContentsView 不会跟着重建；不隐藏会在恢复后继续盖住界面。
     * 无入参。
     */
    hideTakeoverViews() {
        const mainWindow = this.mainWindow;
        if (!mainWindow || mainWindow.isDestroyed()) {
            return;
        }
        for (const windowManager of this.windowManagerMap.values()) {
            try {
                windowManager.hideTakeoverPresentation(mainWindow);
            }
            catch (error) {
                log.error('[InnerBrowser] Failed to hide takeover view:', error);
            }
        }
    }
    /** 销毁全部会话浏览器并释放管理器资源。
     * 无入参。
     */
    destroy() {
        log.info('[InnerBrowser] 开始销毁资源...');
        // 先停扫描及窗口监听，退出过程中不再排入回收任务。
        clearInterval(this.idleTimer);
        this.idleTimer = null;
        this.removeIdleWindowListeners();
        const windowManagers = [...this.windowManagerMap.values()];
        // 先清空注册表再逐个销毁，使宿主关闭回调不能再次查到并销毁同一实例。
        this.windowManagerMap.clear();
        this.activeWindowId = null;
        windowManagers.forEach((windowManager) => {
            windowManager.destroyView();
        });
        this.mainWindow = null;
        log.info('[InnerBrowser] 资源销毁完成');
    }
    /** 绑定主窗口并幂等注册 IPC。
     * @param mainWindow 当前桌面主窗口，重建窗口时替换旧引用。
     */
    innerCreateWindow(mainWindow) {
        log.info(
            `[InnerBrowser] 绑定主窗口（IPC ${this.ipcInitialized ? '复用' : '初始化'}）`,
        );
        this.mainWindow = mainWindow;
        this.startIdleTracking(mainWindow);
        if (!this.ipcInitialized) {
            // 主窗口重建时只更新引用，不重复注册进程级 IPC。
            this.setIpc();
            this.ipcInitialized = true;
            log.info('[InnerBrowser] 进程级 IPC 注册完成');
        }
    }
    /** 注入会话侧栏打开处理器并完成运行时装配。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     * @param openBrowserHandler 请求在桌面界面打开指定会话浏览器的回调。
     * @param innerBrowserIpcMain 经过发送方授权校验的浏览器 IPC 注册入口。
     */
    createWindow(mainWindow,openBrowserHandler,innerBrowserIpcMain) {
        // 门面与进程级 IPC 注册保持一致，重复绑定只更新窗口和业务回调。
        if (!this.ipcInitialized) {
            this.innerBrowserIpcMain = innerBrowserIpcMain;
        }
        this.openBrowserHandler = openBrowserHandler
        this.innerCreateWindow(mainWindow);
    }
}
export const browserWindowManager = new BrowserWindowManager();
