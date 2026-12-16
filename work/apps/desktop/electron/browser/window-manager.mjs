import { app, BrowserWindow, WebContentsView, MessageChannelMain, session, screen } from 'electron';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'fs';
import { basename, dirname, extname, isAbsolute, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { randomUUID } from 'node:crypto';
import { webContents } from 'electron';
import { BrowserDisplayState, browserDisplayError } from './display-state.mjs';
import { createCertificateTrust } from './certificate-trust.mjs';
import {
    DOWNLOAD_BEHAVIOR_EVENT,
    DOWNLOAD_EVENT,
    INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL,
    INNER_BROWSER_DISPLAY_STATE_CHANNEL,
    INNER_BROWSER_ZOOM_FACTOR_CHANGED_CHANNEL,
    INNER_BROWSER_DOWNLOAD_UPDATED_CHANNEL,
    INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL,
    INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL,
    INNER_BROWSER_CHROME_VERSION,
    INNER_BROWSER_CERTIFICATE_STATE_CHANNEL,
    INNER_BROWSER_NEW_TAB_REQUEST_CHANNEL,
    INNER_BROWSER_REQUEST_ENLARGE_WINDOW_CHANNEL,
    INNER_BROWSER_REQUEST_MANUAL_TAKEOVER_CHANNEL,
    INNER_BROWSER_TAB_COMMAND_CHANNEL,
    INNER_BROWSER_TAKEOVER_OVERLAY_VISIBILITY_CHANNEL,
    INNER_BROWSER_THINKING_MESSAGE_CHANNEL,
    INNER_BROWSER_USER_AGENT,
    FILE_UPLOAD_REQUEST_EVENT,
    TARGET_CREATED_EVENT,
    TARGET_DESTROYED_EVENT,
} from './constants.mjs';

const log = console;
const __dirname = dirname(fileURLToPath(import.meta.url));
export class WindowManager {
    // 会话级浏览器标识。
    windowId;
    // 1x1 透明后台宿主，保证 view 在非接管状态继续运行。
    window = null;
    // browser.html 的原生视图；前后台迁移的是同一个实例。
    view = null;
    /** 判断是否处于人工接管生命周期；临时隐藏视图仍保持人工接管。
     * 无入参。
     */
    get takeoverActive() { return this.display.getState().controlPhase === 'manual'; }
    /** 从连接策略派生接管按钮状态，避免再存一份同义状态。
     * 无入参。
     */
    get manualTakeoverRequested() { return this.display.getState().takeoverButtonVisible; }
    // 网页布局版本，仅宽高变化时递增，用于拒绝基于旧布局的自动化快照。
    layoutRevision = 0;
    // 是否按工作区宽度缩放网页 guest；不改变外壳工具栏比例。
    fitWidth = false;
    // browser.html 的启动命令处理是否就绪，不表示业务网页加载完成。
    startupReady = false;
    // 等待外壳初始化的记录集合；就绪时唤醒，销毁时拒绝。
    startupWaiters = new Set();
    // 首次界面交接是否尚未提交；期间允许替换初始快照并阻止提前迁入后台。
    uiStartupPending = false;
    // 销毁当前 view 的闭包，由 createView 安装。
    removeViewFn;
    // 控制 browser.html 内接管浮层的回调。
    setTakeoverOverlayVisible;
    // 主显示器工作区尺寸，用作后台 view 默认边界和缩放基准。
    maxSize = screen.getPrimaryDisplay().workAreaSize;
    // 首次创建时主窗口边界。
    mainBounds;
    // 当前窗口使用的固定下载目录；null 表示每次询问。
    downloadDirectory = null;
    // 下载 id -> 接收中或等待确认保存的任务。
    activeDownloads = new Map();
    // guest webContentsId -> React tabId；CDP 只通过这张已验证的映射发现目标。
    webviewContentsMap = new Map();
    // guest webContentsId -> 用户相对缩放倍数，与适应宽度的基础倍数相乘；切换模式时清空。
    userZoomFactors = new Map();
    // requestId -> 网页标识与一次性应答回调；答复、导航或关闭时移除。
    pendingPageDialogs = new Map();
    // 空闲起点的单调时间戳（毫秒），活动发生时更新；null 表示尚未开始计时。
    // 前台、下载或在途操作受保护时由扫描清空，解除保护后重新计时。
    idleSince = performance.now();
    // 尚未结束的操作数；开始时递增，完成或失败时递减，非零期间禁止空闲回收。
    activeOperations = 0;
    // 当前网页 session 的证书确认控制器，创建视图时安装，销毁时释放。
    certificateTrust = null;
    // 后台宿主关闭时通知上层清理本会话的回调。
    onHostClosed;
    /** 立即加载 browser.html，后台宿主按需创建，不阻塞首开。
     * @param windowId 所属会话的浏览器标识。
     * @param mainBounds 创建会话时桌面主窗口的边界，用于初始布局。
     * @param initialUrl 首次创建时要加载的地址，默认使用空白页。
     * @param onHostClosed 透明后台宿主关闭时通知上层清理会话的回调。
     * @param onStateChanged 展示状态改变后向上层发布快照的回调。
     */
    constructor(windowId, mainBounds, initialUrl = 'about:blank', onHostClosed = (_manager) => { }, onStateChanged = (_state) => { }) {
        this.windowId = windowId;
        // 会话展示与输入控制的状态机，负责版本、连接策略和人工接管握手。
        this.display = new BrowserDisplayState(windowId, state => {
            // 同一份状态先同步给浏览器外壳，再通知上层更新主窗口中的会话界面。
            if (this.view && !this.view.webContents.isDestroyed()) {
                this.view.webContents.send(INNER_BROWSER_DISPLAY_STATE_CHANNEL, state);
            }
            onStateChanged(state);
        });
        this.mainBounds = mainBounds;
        this.onHostClosed = onHostClosed;
        log.info('[InnerBrowser] 创建窗口:', this.windowId, mainBounds.width * 0.9, mainBounds.height * 0.9);
        this.removeViewFn = () => { };
        this.setTakeoverOverlayVisible = (_visible) => { };
        this.createView(initialUrl);
    }
    /** 将最近活动时刻更新为现在；已关闭实例不再续期。
     * 无入参。
     */
    recordActivity() {
        if (!this.display.isClosed()) this.idleSince = performance.now();
    }
    /** 在异步等待前登记在途操作，返回完成或失败时调用的幂等释放函数。
     * 无入参。
     */
    beginActivity() {
        if (this.display.isClosed()) throw browserDisplayError('closed', '浏览器已关闭。');
        this.activeOperations += 1;
        this.idleSince = null;
        let finished = false;
        return () => {
            // 同一操作的重复收尾不能减少其他并发操作的计数。
            if (finished) return;
            finished = true;
            this.activeOperations -= 1;
            // 每次收尾都续期；其他操作仍在途时，扫描器继续保护，最后一个结束后重新计满。
            this.recordActivity();
        };
    }
    /** 判断是否连续空闲达到阈值；持续保护时清空起点，解除保护后重新计时。
     * @param protectedNow 当前是否因前台展示或进行中的下载受到保护。
     * @param now 与活动记录使用相同单调时钟的当前时刻。
     * @param timeoutMs 连续空闲的关闭阈值，单位为毫秒。
     */
    isIdleExpired(protectedNow, now, timeoutMs) {
        if (this.display.isClosed()) return false;
        if (protectedNow || this.activeOperations > 0) {
            this.idleSince = null;
            return false;
        }
        if (this.idleSince === null) this.idleSince = now;
        return now - this.idleSince >= timeoutMs;
    }
    /** 从现有下载记录派生保护状态；暂停、完成或已移除的下载不持续保护。
     * 无入参。
     */
    hasActiveDownload() {
        return [...this.activeDownloads.values()].some(download => !download.completed &&
            !download.dismissed && download.item.getState() === 'progressing' && !download.item.isPaused());
    }
    /** 监听外壳及每个标签的原生事件，任一标签活动都为整个实例续期。
     * @param contents browser.html 外壳或实际网页的 webContents。
     */
    watchActivity(contents) {
        const touch = () => this.recordActivity();
        const events = [
            'input-event', 'before-input-event',
            'did-start-navigation', 'did-navigate', 'did-navigate-in-page',
            'did-start-loading', 'did-stop-loading',
            'page-title-updated', 'page-favicon-updated', 'zoom-changed',
            'media-started-playing', 'media-paused',
        ];
        for (const name of events) contents.on(name, touch);
        contents.once('destroyed', () => {
            // 标签关闭也算活动；同时移除监听，避免保留已销毁网页的引用。
            for (const name of events) contents.removeListener(name, touch);
            this.recordActivity();
        });
    }
    /** 判断请求是否指向本会话，不向调用方暴露会话字段。
     * @param windowId 请求中携带的会话浏览器标识。
     */
    belongsToSession(windowId) {
        return this.windowId === windowId;
    }
    /** 判断 IPC 发送方是否为本会话的 browser.html 外壳。
     * @param senderId 发出请求的 webContents 标识。
     */
    ownsShellSender(senderId) {
        return this.view?.webContents.id === senderId;
    }
    /** 检查网页存活、类型和宿主归属，供固定目标的自动化操作复核。
     * @param contents 本次操作固定的网页 webContents。
     */
    ownsWebview(contents) {
        return contents && !contents.isDestroyed() && contents.getType() === 'webview'
            && contents.hostWebContents?.id === this.view?.webContents.id;
    }
    /** 生成浏览器创建或复用入口返回的状态，不交出内部状态机。
     * 无入参。
     */
    describeBrowser() {
        return {
            // 保持创建入口原有的成功响应结构。
            ok: true,
            // 当前完整展示快照，供渲染层按版本同步输入状态。
            state: this.display.getState(),
            // 是否仍处于人工接管生命周期，与临时显隐无关。
            takeoverActive: this.takeoverActive,
            // 当前连接策略决定的接管按钮状态。
            manualTakeoverRequested: this.manualTakeoverRequested,
        };
    }
    /** 标记首次界面交接开始，完成展示前阻止提前迁入后台宿主。
     * 无入参。
     */
    beginUiStartup() {
        this.uiStartupPending = true;
    }
    /** 校验证书请求与网页归属，执行提示准备或一次性信任确认。
     * @param event 发起请求的 IPC 事件，只接受当前外壳的主框架。
     * @param request 包含 tabId、revision、action 及确认标识的证书请求。
     */
    async trustCertificate(event, request) {
        if (event.senderFrame !== event.sender.mainFrame
            || !Number.isSafeInteger(request?.tabId) || !Number.isSafeInteger(request?.revision)
            || !['prepare', 'approve'].includes(request.action)
            || (request.action === 'approve' && typeof request.confirmationId !== 'string')) {
            throw browserDisplayError('unauthorized', '无法信任此站点证书。');
        }
        const guestId = [...this.webviewContentsMap].find(([, tabId]) => tabId === request.tabId)?.[0];
        const guest = guestId === undefined ? null : webContents.fromId(guestId);
        // 映射之外仍核对原生宿主和 session，旧标签与其他会话的网页不能获得例外。
        if (!guest || guest.isDestroyed() || guest.hostWebContents !== event.sender
            || guest.session !== this.view.webContents.session) {
            throw browserDisplayError('unauthorized', '无法信任此站点证书。');
        }
        if (request.action === 'prepare') {
            // ok 表示准备成功；prompt 是绑定网页及证书版本的一次性确认提示。
            return { ok: true, prompt: this.certificateTrust.prepare(guest.id, request.revision) };
        }
        const approved = await this.certificateTrust.approve(guest.id, request.revision, request.confirmationId);
        // ok 表示确认请求已处理；approved 表示证书例外是否获准。
        return { ok: true, approved };
    }
    /** 接收输入状态确认，并在展示队列允许时显示视图或准备后台宿主。
     * @param instanceId 外壳确认的浏览器实例标识。
     * @param revision 外壳已应用的输入状态版本。
     * @param mainWindow 当前桌面主窗口，用于判断视图挂载位置。
     * @param presentationVisible 当前展示绑定是否属于本实例且要求显示。
     * @param presentationOperation 已排队展示操作的尾部任务，后台迁移须让它先执行。
     */
    acknowledgeInteraction(instanceId, revision, mainWindow, presentationVisible, presentationOperation) {
        const currentInputConfirmed = this.display.confirmInput(instanceId, revision);
        if (currentInputConfirmed && presentationVisible) {
            this.view.setVisible(true);
        }
        else if (currentInputConfirmed &&
            !mainWindow.contentView.children.includes(this.view)) {
            // 不能 await 队列：其中的展示任务可能正等待本次 ACK，否则会相互阻塞。
            void presentationOperation.then(() => {
                if (this.uiStartupPending) return;
                const view = this.view;
                // 队列执行时重新检查，等待期间可能已关闭或完成主窗口挂载。
                if (this.display.isClosed() || !view || view.webContents.isDestroyed() ||
                    mainWindow.isDestroyed() || mainWindow.contentView.children.includes(view)) return;
                this.moveToHiddenHost(mainWindow);
            }).catch(error => log.error('[InnerBrowser] 后台宿主准备失败:', error));
        }
    }
    /** 校验调用方状态版本后申请人工接管，完成设备尺寸清理和输入握手。
     * @param expectedRevision 调用方看到的展示状态版本，过期时拒绝接管。
     */
    async requestManualTakeover(expectedRevision) {
        this.display.checkRevision(expectedRevision);
        // 人工接管的设备清理及输入握手结束前，实例始终受保护。
        const finish = this.beginActivity();
        try {
            await this.display.beginManual(async () => {
                await this.clearDeviceMetrics();
            });
            // ok 表示接管握手成功；state 是完成设备清理及输入确认后的展示快照。
            return { ok: true, state: this.display.getState() };
        } finally { finish(); }
    }
    /** 判断展示请求是否属于当前浏览器实例。
     * @param instanceId 渲染层持有的浏览器实例标识。
     */
    matchesDisplayInstance(instanceId) {
        return this.display.matchesInstance(instanceId);
    }
    /** 检查展示绑定是否已释放，首次使用时创建退休记录。
     * @param bindingId 渲染层本次挂载的唯一绑定标识。
     */
    isPresentationRetired(bindingId) {
        // 已释放的展示绑定集合，按首次展示请求延迟创建，生命周期跟随本会话实例。
        if (!this.retiredPresentationBindings) this.retiredPresentationBindings = new Set();
        return this.retiredPresentationBindings.has(bindingId);
    }
    /** 永久作废旧展示绑定，延迟到达的布局请求不能重新取得视图。
     * @param bindingId 要作废的渲染层展示绑定标识。
     */
    retirePresentation(bindingId) {
        this.retiredPresentationBindings.add(bindingId);
    }
    /** 释放展示绑定，必要时结束首次启动等待并将视图移回后台。
     * @param bindingId 要释放的渲染层展示绑定标识。
     * @param mainWindow 当前承载浏览器展示的桌面主窗口。
     * @param ownsPresentation 此绑定是否为主窗口当前持有的展示绑定。
     */
    async releasePresentation(bindingId, mainWindow, ownsPresentation) {
        this.retirePresentation(bindingId);
        if (ownsPresentation) {
            await this.suspendTakeover(mainWindow);
        }
        else if (this.uiStartupPending) {
            this.uiStartupPending = false;
            await this.suspendTakeover(mainWindow);
        }
    }
    /** 应用可选启动快照并等待当前输入版本确认，尚不挂载视图。
     * @param startup 首次界面交接快照；未提供时只等待输入确认。
     */
    async preparePresentation(startup) {
        if (startup) await this.applyStartup(startup);
        await this.display.waitForCurrentAck();
    }
    /** 异步准备后再次检查绑定和实例，避免关闭或释放后继续挂载。
     * @param bindingId 准备展示的渲染层绑定标识。
     */
    canPresent(bindingId) {
        return !this.retiredPresentationBindings.has(bindingId) && !this.display.isClosed();
    }
    /** 按展示模式恢复设备尺寸、缩放并将视图隐藏挂载到主窗口。
     * @param mainWindow 本次展示使用的桌面主窗口。
     * @param bounds 渲染层测量得到的原生视图区域。
     * @param fitWidth 是否启用网页适应宽度模式。
     */
    async mountPresentation(mainWindow, bounds, fitWidth) {
        if (this.fitWidth && fitWidth !== true) await this.clearDeviceMetrics();
        this.setFitWidth(fitWidth === true);
        await this.attachToMainWindow(mainWindow, bounds);
    }
    /** 展示完成后恢复可选选区焦点，再允许外壳执行首次导航。
     * @param startup 已应用的首次界面交接请求；未提供时不执行启动命令。
     */
    async completeStartup(startup) {
        if (!startup) return;
        if (startup.snapshot.addressSelection && !this.display.getState().inputBlocked) {
            this.view.webContents.focus();
        }
        // type 提交首次导航；revision 指定已同步的启动快照版本。
        await this.requestTabCommand({type: 'startup-start', revision: startup.snapshot.revision});
        this.uiStartupPending = false;
    }
    /** 校验文件选择请求的网页与节点归属，再回填文件或派发取消事件。
     * @param event 发起选择操作的浏览器外壳 IPC 事件。
     * @param request 包含 action、webContentsId、backendNodeId 和所选路径的请求。
     */
    async completeFileChooser(event, request) {
        // 响应中 ok 表示选择或取消是否完成；error 在请求、路径或节点失效时说明原因。
        if (request?.action !== 'select' && request?.action !== 'cancel') {
            return { ok: false, error: 'Unsupported file chooser action' };
        }
        // 不能只信任 renderer 提交的 id：guest 必须由当前 sender 托管且已登记到该窗口。
        const targetContents = webContents.fromId(request.webContentsId);
        if (!targetContents || targetContents.isDestroyed() ||
            targetContents.getType() !== 'webview' ||
            targetContents.hostWebContents.id !== event.sender.id ||
            !this.webviewContentsMap.has(targetContents.id) ||
            !Number.isSafeInteger(request.backendNodeId)) {
            return { ok: false, error: 'File chooser target is unavailable' };
        }
        if (request.action === 'select') {
            // 路径必须真实存在；文件/目录类型由原 input 模式和 renderer 选择器约束。
            if (!Array.isArray(request.paths) || request.paths.length === 0 ||
                request.paths.some(path => typeof path !== 'string' || !isAbsolute(path) || !existsSync(path))) {
                return { ok: false, error: 'Selected file path is invalid' };
            }
            // Electron dialog 无法回填被拦截的 input，必须通过 CDP 写入文件列表。
            await targetContents.debugger.sendCommand('DOM.setFileInputFiles', {
                // 用户已确认且通过绝对路径及存在性检查的文件列表。
                files: request.paths,
                // 被拦截的原 file input 后端节点标识。
                backendNodeId: request.backendNodeId,
            });
            return { ok: true };
        }
        // cancel 需要先解析远程对象，才能在具体 input 实例上派发 DOM 事件。
        const { object } = await targetContents.debugger.sendCommand('DOM.resolveNode', {
            // 解析原 file input，避免把取消事件发给其他控件。
            backendNodeId: request.backendNodeId,
        });
        if (!object.objectId) {
            return { ok: false, error: 'File input is unavailable' };
        }
        // 取消时在原 input 上派发 cancel，让页面自己的监听器正常收尾。
        await targetContents.debugger.sendCommand('Runtime.callFunctionOn', {
            // 已解析的 file input 远程对象句柄，作为函数的 this。
            objectId: object.objectId,
            // 在该控件派发可冒泡的取消事件，让页面监听器收到取消结果。
            functionDeclaration: 'function() { this.dispatchEvent(new Event("cancel", { bubbles: true })); }',
        });
        return { ok: true };
    }
    /** 校验外壳、会话和原生网页分区后同步标签目标，关闭时撤销映射。
     * @param event 同步目标的 IPC 事件，只接受本外壳主框架。
     * @param windowId 渲染层提交的所属会话标识。
     * @param tabId 外壳分配的标签页标识。
     * @param webContentsId 原生网页标识；null 表示标签关闭。
     */
    syncWebviewTarget(event, windowId, tabId, webContentsId) {
        // browser.html 只能登记自己托管的 guest，阻止跨窗口伪造 CDP target。
        if (!this.belongsToSession(windowId) || event.senderFrame !== event.sender.mainFrame) {
            return;
        }
        if (webContentsId === null) {
            // null 表示 tab 已关闭，立即删除映射并发布 targetDestroyed。
            this.registerWebviewTarget(tabId, null);
            return;
        }
        if (!Number.isSafeInteger(webContentsId) || webContentsId <= 0) {
            return;
        }
        // 校验 guest 的 hostWebContents，防止登记其它窗口的 webContentsId。
        const targetContents = webContents.fromId(webContentsId);
        if (!targetContents || targetContents.isDestroyed() ||
            targetContents.getType() !== 'webview' ||
            targetContents.hostWebContents !== event.sender ||
            targetContents.session !== this.view.webContents.session) {
            return;
        }
        this.registerWebviewTarget(tabId, targetContents);
    }
    /** 按当前活动标签解析固定网页，不回退到其他标签或会话。
     * 无入参。
     */
    async resolveActivePage() {
        // 失败时 ok=false，errorCode 标识目标未就绪，error 说明原因；不选择其他标签替代。
        if (!await this.waitForWebviewTarget()) {
            return { ok: false, errorCode: 'inner_browser_target_not_ready',
                error: '当前任务网页尚未就绪，请先通过 browser_navigate 打开网页。' };
        }
        // 先等任意 guest 建立，再向外壳读取活动标签，随后等待该标签的具体映射。
        const activeTabId = await this.getActiveTabId();
        if (Number.isSafeInteger(activeTabId) && activeTabId > 0) {
            await this.waitForWebviewTarget(activeTabId);
        }
        const webContentsId = Number.isSafeInteger(activeTabId) && activeTabId > 0
            ? this.findTabTargets(activeTabId)[0]
            : null;
        const contents = webContentsId ? webContents.fromId(webContentsId) : null;
        // 等待期间 guest 可能关闭或重建，取到映射后仍需核对原生对象存活与宿主归属。
        if (!this.ownsWebview(contents)) {
            return { ok: false, errorCode: 'inner_browser_target_not_ready',
                error: 'The active Lingxi page is unavailable; no other tab was selected.' };
        }
        // ok 表示目标有效；manager 为所属会话；contents 固定本次网页；activeTabId 为外壳活动标签。
        return { ok: true, manager: this, contents, activeTabId };
    }
    /** 顺序清理本会话的网页存储与 HTTP 缓存，保持原有失败结果。
     * 无入参。
     */
    async clearSessionCache() {
        log.info('[InnerBrowser] 收到清理缓存请求，会话:', this.windowId);
        const targetSession = this.view.webContents.session;
        // 存储与 HTTP 缓存全部清理结束后再释放保护，失败路径同样重新计时。
        const finish = this.beginActivity();
        try {
            // storage 与 HTTP cache 是两套存储，必须分别清理。
            await targetSession.clearStorageData();
            await targetSession.clearCache();
            return true;
        }
        catch (err) {
            log.error('[InnerBrowser] 清理缓存失败:', err);
            return false;
        }
        finally { finish(); }
    }
    /** 从主窗口解除本视图的原生挂载关系，不销毁网页。
     * @param mainWindow 可能承载本视图的桌面主窗口。
     */
    detachFromMainWindow(mainWindow) {
        if (this.view && mainWindow && !mainWindow.isDestroyed() &&
            mainWindow.contentView.children.includes(this.view)) {
            mainWindow.contentView.removeChildView(this.view);
        }
    }
    /** 壳整页恢复时只隐藏人工接管视图，保留页面和接管状态。
     * @param mainWindow 当前桌面主窗口。
     */
    hideTakeoverPresentation(mainWindow) {
        if (!this.takeoverActive) return;
        this.syncTakeoverPresentation(mainWindow, false);
    }
    /** 查询本会话与指定标签关联的网页 id，不向外提供可修改的内部映射。
     * @param tabId 要定位的浏览器标签标识。
     */
    findTabTargets(tabId) {
        return [...this.webviewContentsMap]
            .filter(([, mappedTabId]) => mappedTabId === tabId)
            .map(([contentsId]) => contentsId);
    }
    getZoomFactor(tabId) {
        const contentsId = this.findTabTargets(tabId)[0];
        if (contentsId === undefined) return null;
        const contents = webContents.fromId(contentsId);
        if (!contents || contents.isDestroyed()) return null;
        return contents.getZoomFactor();
    }
    notifyZoomFactor(contentsId, zoomFactor, userInitiated = false) {
        const tabId = this.webviewContentsMap.get(contentsId);
        if (tabId === undefined || !this.view || this.view.webContents.isDestroyed()) return;
        this.view.webContents.send(INNER_BROWSER_ZOOM_FACTOR_CHANGED_CHANNEL, { tabId, zoomFactor, userInitiated });
    }
    /** 保留已有诊断入口的实时映射约定，持有结果的调用方仍能观察后续标签变化。
     * 常规业务使用目标查询和订阅操作；本次职责整理不改变旧入口的返回语义。
     * 无入参。
     */
    getWebviewContentsMap() {
        return this.webviewContentsMap;
    }
    /** 从候选原生内容中描述本会话可公开的调试网页，不包含外壳和其他会话。
     * @param allContents Electron 枚举的原生 webContents 候选列表。
     */
    describeDebugPages(allContents) {
        return allContents.filter(contents => {
            const contentsUrl = contents.getURL();
            const belongsToSession = this.webviewContentsMap.has(contents.id);
            return belongsToSession && (contents.getType() === 'browserView' ||
                contents.getType() === 'webview' ||
                (contentsUrl.startsWith('http') && !contentsUrl.includes('localhost')));
        }).map(contents => ({
            // 原生网页标识，便于客户端关联已有调试目标。
            id: contents.id,
            // 浏览器标签标识，用于组装 CDP target 地址。
            tabId: this.webviewContentsMap.get(contents.id),
            // 本次枚举时的网页标题。
            title: contents.getTitle(),
            // Electron 原生内容类型，供调试目标发现判断网页类别。
            type: contents.getType(),
            // 本次枚举时网页的实际地址，不包含可修改的窗口对象。
            url: contents.getURL(),
        }));
    }
    /** 订阅本视图的标签目标事件，返回固定到原事件源的生命周期操作。
     * @param onCreated 标签目标首次登记时接收 tabId 与网页对象的回调。
     * @param onDestroyed 标签目标撤销时接收 tabId 的回调。
     */
    watchTargets(onCreated, onDestroyed) {
        const source = this.view.webContents;
        source.on(TARGET_CREATED_EVENT, onCreated);
        source.on(TARGET_DESTROYED_EVENT, onDestroyed);
        return {
            /** 检查订阅时固定的外壳是否已销毁，不改选后续创建的视图。
             * 无入参。
             */
            isClosed() {
                return source.isDestroyed();
            },
            /** 解除本次订阅，支持初始化失败和连接关闭各自的清理条件。
             * @param skipDestroyed 是否跳过已销毁事件源，连接关闭时使用 true。
             */
            stop(skipDestroyed = false) {
                if (skipDestroyed && source.isDestroyed()) return;
                source.removeListener(TARGET_CREATED_EVENT, onCreated);
                source.removeListener(TARGET_DESTROYED_EVENT, onDestroyed);
            },
        };
    }
    /** 返回本会话所有已登记标签的标识副本，供目标发现通知使用。
     * 无入参。
     */
    listTargetTabIds() {
        return [...this.webviewContentsMap.values()];
    }
    /** 捕获快照的网页、节点映射、文档与本实例布局版本。
     * @param contents 生成快照时固定的网页 guest。
     * @param byUid 快照 uid 到后端 DOM 节点标识的映射。
     * @param document 生成快照时的文档后端节点标识。
     */
    captureSnapshotContext(contents, byUid, document) {
        return {
            // 生成快照时固定的网页，用于检测活动标签变化。
            contents,
            // 快照 uid -> 后端 DOM 节点标识，由自动化执行器消费。
            byUid,
            // 快照对应的文档后端节点标识，用于检测导航。
            document,
            // 快照对应的布局版本，用于拒绝视口尺寸变化后的节点操作。
            layoutRevision: this.layoutRevision,
        };
    }
    /** 判断快照网页和布局是否仍与本次操作一致，文档校验由自动化执行器继续完成。
     * @param snapshot 上一次保存的快照上下文。
     * @param contents 本次操作固定的网页 guest。
     */
    matchesSnapshotLayout(snapshot, contents) {
        return snapshot.contents === contents && snapshot.layoutRevision === this.layoutRevision;
    }
    /** 登记一个自动化命令，返回该命令完成或失败时使用的释放函数。
     * @param method 正在执行的 CDP 方法名。
     */
    beginAutomationCommand(method) {
        return this.display.beginCommand(method);
    }
    /** 为内部工具取得输入控制权，握手失败由状态机释放令牌。
     * @param options exclusive 指定是否以独占方式运行本次工具。
     */
    async acquireAutomationControl(options) {
        // 从等待控制权开始保护，取得控制权后由调用方释放时结束保护。
        const finish = this.beginActivity();
        try {
            const release = await this.display.acquireInternalControl(options);
            return () => {
                try { release(); }
                finally { finish(); }
            };
        } catch (error) {
            finish();
            throw error;
        }
    }
    /** 登记外部自动化连接的交互策略，返回等待输入确认所需的状态快照。
     * @param connectionId 当前外部连接的唯一标识。
     * @param policy 此连接声明的交互策略。
     */
    registerAutomationConnection(connectionId, policy) {
        return this.display.registerConnection(connectionId, policy);
    }
    /** 释放一个外部自动化连接的策略，不影响其他连接。
     * @param connectionId 要释放的外部连接标识。
     */
    releaseAutomationConnection(connectionId) {
        this.display.unregisterConnection(connectionId);
    }
    /** 等待指定或当前输入状态确认，供连接握手和命令执行使用。
     * @param revision 指定的状态版本；未提供时等待调用时的当前版本。
     */
    waitForInteraction(revision) {
        return revision === undefined ? this.display.waitForCurrentAck() : this.display.waitForAck(revision);
    }
    /** 按需创建透明后台宿主；已销毁的会话不能重新创建宿主。
     * 无入参。
     */
    ensureHiddenHost() {
        // 宿主已销毁或会话已释放都属于关闭状态，不在迟到的异步回调中重新创建窗口。
        if (this.display.isClosed() || this.window?.isDestroyed()) {
            throw browserDisplayError('closed', '浏览器已关闭。');
        }
        if (this.window) return this.window;
        // 保持原生窗口 show=true 并设为全透明，使后台页面继续绘制；不使用 hide 停止展示。
        this.window = new BrowserWindow({
            // 后台宿主的屏幕横坐标，放在左上角外侧。
            x: -1,
            // 后台宿主的屏幕纵坐标，与 x 配合定位。
            y: -1,
            // 宿主仅占一个逻辑像素；网页绘制尺寸由 view 单独维护。
            width: 1,
            // 宿主高度保持一个逻辑像素。
            height: 1,
            frame: false, // 隐藏系统窗口边框。
            // type 仅在 Linux 使用工具栏窗口类型，配合任务栏排除。
            ...(process.platform === 'linux' ? { type: 'toolbar' } : {}), //Linux系统任务栏隐藏肖窗口
            // 不为透明宿主创建任务栏入口。
            skipTaskbar: true,
            // 原生宿主窗口标题，不是网页标签标题。
            title: 'Mini Browser',
            // 完全透明的宿主背景色。
            backgroundColor: '#00000000',
            // 后台宿主不占用系统置顶层级。
            alwaysOnTop: false,
            // 保持原生窗口显示状态，让隐藏网页仍可绘制与捕获。
            show: true,
            opacity: 0.0, // 几乎完全透明，但保持渲染（人眼几乎看不见，但能正常捕获）
            resizable: false, // 禁止用户调整大小
            movable: false, // 禁止用户移动
            focusable: true, // 保持可渲染状态；鼠标交互由 setIgnoreMouseEvents 禁用。
            // 仅配置透明宿主的渲染环境，实际网页使用各自 guest。
            webPreferences: {
                // 允许使用 Electron 的 webview 标签能力。
                webviewTag: true,
                // 宿主页面不直接获得 Node.js API。
                nodeIntegration: false,
                // 隔离页面与预加载脚本的 JavaScript 上下文。
                contextIsolation: true,
                // 外壳窗口与网页 guest 分区分离，外壳不复用网页登录态。
                partition: `persist:custom-window-${this.windowId}`,
                // 后台仍保持定时器与绘制活动，避免截图停滞。
                backgroundThrottling: false,
                // 透明宿主启用渲染进程沙箱。
                sandbox: true,
                // 使用原生窗口绘制路径，不启用离屏渲染。
                offscreen: false,
                // 仅作用于不加载外部网页的透明宿主；实际网页在下方独立 guest 中运行。
                webSecurity: true,
                // HTTPS 上下文不允许执行不安全的主动内容。
                allowRunningInsecureContent: false,
                // 禁用 WebRTC 以避免 STUN 服务器连接错误
                disableBlinkFeatures: 'PeerConnection',
            }
        });
        this.window.once('closed', () => this.onHostClosed(this));
        // 透明宿主不接收真实鼠标；CDP 输入直接发给 guest，不依赖宿主命中测试。
        // forward=false 不向透明宿主转发鼠标移动事件。
        this.window.setIgnoreMouseEvents(true, { forward: false });
        return this.window;
    }
    /** 仅向已登记 guest 对应的标签页发布证书状态。
     * @param guestId 网页 guest 的 webContents 标识。
     * @param state 当前事件或任务要发布的状态值。
     */
    notifyCertificateState(guestId, state) {
        // 证书事件可能早于标签登记或晚于标签关闭，只有仍有映射的 guest 才向外壳发布。
        const tabId = this.webviewContentsMap.get(guestId);
        if (tabId !== undefined && this.view && !this.view.webContents.isDestroyed()) {
            // tabId 定位外壳标签；state 是该标签最新的证书提示状态。
            this.view.webContents.send(INNER_BROWSER_CERTIFICATE_STATE_CHANNEL, { tabId, state });
        }
    }
    /**
     * 真正销毁会话浏览器时，先处理随目录弹框失去操作入口的暂停下载。
     * 这里只主动取消 destinationPath 为 null 的任务，不改变已选目录任务的处理方式。
     * 未结束的下载由 done 清理；已经接收完成的待选任务直接清理。
     * 此入口不清理网页缓存、Cookie、固定下载目录设置或用户已完成的文件。
     * 无入参。
     */
    destroyView() {
        // 先结束需要外壳交互的网页弹窗与启动等待，避免视图消失后调用方永久挂起。
        this.cancelPageDialogs();
        for (const waiter of [...this.startupWaiters]) waiter.reject(browserDisplayError('closed', '浏览器已关闭。'));
        // 清除适应宽度标记后仍需应用一次缩放，趁 guest 存活恢复正常比例。
        this.setFitWidth(false);
        if (this.view && !this.view.webContents.isDestroyed()) {
            this.updateViewBounds(this.view.getBounds());
        }
        this.certificateTrust?.dispose();
        this.certificateTrust = null;
        // 状态机释放会拒绝尚未完成的控制等待；旧实例状态不得带入下一次创建。
        this.display.dispose();
        // 弹框随 view 销毁后无法再选择目录；仅取消这类任务，已选目录的下载不在此处取消。
        // 使用快照遍历，避免 cancel 同步触发 done、删除活动索引时影响本次遍历。
        for (const [downloadId, download] of [...this.activeDownloads]) {
            if (download.destinationPath !== null) {
                continue;
            }
            try {
                // 复用取消入口，兼容已经接收完成但尚未确认目录的任务。
                this.cancelDownload(downloadId);
            }
            catch (error) {
                // 单个任务取消失败不能阻断其他任务处理和浏览器关闭。
                log.error('[InnerBrowser] Failed to cancel pending download:', error);
            }
        }
        // removeViewFn 统一记录 view 清理异常。
        this.removeViewFn();
        this.webviewContentsMap.clear();
        // 移除所有子视图后销毁浏览器窗口
        const window = this.window;
        // 先断开宿主引用，再触发原生关闭事件，避免关闭回调重入时继续持有旧窗口。
        this.window = null;
        if (window && !window.isDestroyed()) {
            try {
                // 关闭 browserWindow 的所有 webContents
                const contents = window.webContents;
                if (contents && !contents.isDestroyed()) {
                    contents.closeDevTools();
                    contents.close();
                }
                window.destroy();
                log.info('[InnerBrowser] 浏览器窗口已销毁');
            }
            catch (error) {
                log.error('[InnerBrowser] 销毁浏览器窗口时出错:', error);
            }
        }
    }
    /** 把 view 从隐藏宿主迁移到主窗口，并按 React 占位区域设置边界。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     * @param customBounds 调用方指定的视图边界，未指定时沿用主窗口布局。
     */
    async startTakeover(mainWindow, customBounds) {
        // 人工输入策略切换完成后才挂载视图，清除自动化的设备尺寸覆盖也属于切换步骤。
        await this.display.beginManual(async () => {
            await this.clearDeviceMetrics();
        });
        await this.attachToMainWindow(mainWindow, customBounds || this.mainBounds);
    }
    /** 迁移并挂载真实页面；此方法不切换输入控制权，也不负责最终显现视图。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     * @param boundsToUse 本次挂载要应用的原生视图边界。
     */
    async attachToMainWindow(mainWindow, boundsToUse) {
        if (!this.view || this.view.webContents.isDestroyed()) {
            throw new Error('WebContentsView 不存在');
        }
        // 判断 view 当前归属，避免重复 addChildView 抛出原生层错误。
        const attachedToMainWindow = mainWindow.contentView.children.includes(this.view);
        const inHiddenHost = !attachedToMainWindow && this.window && !this.window.isDestroyed()
            && this.window.contentView.children.includes(this.view);
        // 挂载前先设置边界，避免原生 view 以全屏尺寸闪现一帧。
        // 透明宿主只有 1x1，设置区域时使用原点坐标；主窗口内的坐标在移出宿主后恢复。
        // 后台沿用 boundsToUse 的尺寸，仅将 x、y 归零到宿主内容区原点。
        this.updateViewBounds(inHiddenHost ? { ...boundsToUse, x: 0, y: 0 } : boundsToUse);
        if (!attachedToMainWindow) {
            // 迁移前检查原生对象，已关闭的会话或主窗口不能继续挂载。
            if (!this.view || this.view.webContents.isDestroyed() || mainWindow.isDestroyed()) {
                throw browserDisplayError('closed', '浏览器已关闭。');
            }
            // 迁移时先隐藏，避免旧帧覆盖主窗口；最终显隐由展示同步或输入 ACK 路径处理。
            this.view.setVisible(false);
            this.setTakeoverOverlayVisible(true);
            if (this.window && !this.window.isDestroyed() && this.window.contentView.children.includes(this.view)) {
                this.window.contentView.removeChildView(this.view);
            }
            if (inHiddenHost) this.updateViewBounds(boundsToUse);
            // 原生页在占位层之上，控制与遮罩都由 browser.html 自己渲染。
            mainWindow.contentView.addChildView(this.view);
        }
    }
    /** 外壳完成初始化后唤醒全部启动等待者。
     * 无入参。
     */
    markStartupReady() {
        // 此标记表示 browser.html 的命令处理已就绪，不代表业务网页已经加载完成。
        this.startupReady = true;
        // resolve 会移除各自等待记录，使用快照遍历不依赖集合在回调中的变化。
        for (const waiter of [...this.startupWaiters]) waiter.resolve();
    }
    /** 校验完整启动快照，等待外壳就绪并确认已应用同一版本。
     * @param startup 浏览器启动交接请求，包含最终地址与界面启动状态。
     */
    async applyStartup(startup) {
        const snapshot = startup.snapshot;
        // 快照整体校验后才发送：限制标签数量、版本范围和草稿长度，拒绝不完整状态。
        if (typeof startup.commit !== 'boolean' || !snapshot ||
            !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
            !Number.isSafeInteger(snapshot.initialTabId) || !Number.isSafeInteger(snapshot.activeTabId) ||
            typeof snapshot.settingsOpen !== 'boolean' || !Array.isArray(snapshot.tabs) ||
            snapshot.tabs.length < 1 || snapshot.tabs.length > 100 ||
            snapshot.tabs.some(item => !item?.tab || !Number.isSafeInteger(item.tab.id) ||
                !Number.isSafeInteger(item.navigationRevision) || item.navigationRevision < 0 || item.navigationRevision > snapshot.revision ||
                typeof item.tab.url !== 'string' || typeof item.tab.title !== 'string' ||
                typeof item.draft !== 'string' || item.draft.length > 16384 ||
                (item.pendingUrl !== null && (typeof item.pendingUrl !== 'string' || item.pendingUrl.length > 16384))) ||
            // 标签 id 必须唯一且活动标签存在，地址栏选区也必须是非负且有序的区间。
            new Set(snapshot.tabs.map(item => item.tab.id)).size !== snapshot.tabs.length ||
            !snapshot.tabs.some(item => item.tab.id === snapshot.activeTabId) ||
            (snapshot.addressSelection !== null && (!snapshot.addressSelection ||
                !Number.isSafeInteger(snapshot.addressSelection.tabId) ||
                !Number.isSafeInteger(snapshot.addressSelection.start) || snapshot.addressSelection.start < 0 ||
                !Number.isSafeInteger(snapshot.addressSelection.end) || snapshot.addressSelection.end < snapshot.addressSelection.start))) {
            throw new TypeError('无效的浏览器启动状态');
        }
        if (!this.startupReady) {
            // 通过状态机管理等待与超时；销毁路径也会拒绝同一批启动等待者。
            await this.display.wait(this.startupWaiters, {}, 'startup_not_ready', '浏览器启动失败，请重新打开。', 30000);
        }
        if (this.display.isClosed()) throw browserDisplayError('closed', '浏览器已关闭。');
        // 只有首次交接允许替换初始状态；后续同步保留外壳自身的版本处理规则。
        // type 应用启动快照；snapshot 为已校验的完整界面状态；replace 仅在首次交接期间允许替换。
        const revision = await this.requestTabCommand({type: 'startup-apply', snapshot, replace: this.uiStartupPending});
        // 收到响应还不等于应用成功，必须确认外壳接受的就是当前快照版本。
        if (revision !== snapshot.revision) throw browserDisplayError('startup_stale', '浏览器启动状态尚未同步。');
    }
    /** 更新真实区域，适应宽度时只缩放网页，保留浏览器控制栏尺寸。
     * @param bounds 目标视图的坐标及宽高，单位为原生窗口坐标。
     */
    updateViewBounds(bounds) {
        if (!this.view || this.view.webContents.isDestroyed()) {
            return;
        }
        const currentBounds = this.view.getBounds();
        const boundsChanged = currentBounds.x !== bounds.x ||
            currentBounds.y !== bounds.y ||
            currentBounds.width !== bounds.width ||
            currentBounds.height !== bounds.height;
        const sizeChanged = currentBounds.width !== bounds.width ||
            currentBounds.height !== bounds.height;
        if (boundsChanged) {
            this.view.setBounds(bounds);
        }
        // 即使原生边界未变化，fitWidth 也可能已切换，因此仍为所有存活标签更新缩放。
        for (const contentsId of this.webviewContentsMap.keys()) {
            const contents = webContents.fromId(contentsId);
            if (contents && !contents.isDestroyed()) {
                this.applyGuestZoom(contents, bounds.width);
            }
        }
        // 宽高变化会改变网页布局并使自动化快照失效；仅移动位置不增加布局版本。
        if (sizeChanged) this.layoutRevision += 1;
    }
    /** 临时遮挡只改变原生显示，尺寸更新不重新触发人工接管。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     * @param visible 浏览器面板当前是否应显示。
     * @param bounds 目标视图的坐标及宽高，单位为原生窗口坐标。
     */
    syncTakeoverPresentation(mainWindow, visible, bounds) {
        // 临时显隐仅操作已经挂在主窗口的 view，不能把后台视图重新迁移过来。
        if (!this.view || this.view.webContents.isDestroyed() ||
            mainWindow.isDestroyed() || !mainWindow.contentView.children.includes(this.view)) {
            return;
        }
        if (visible) {
            // 恢复显示前先更新占位区域尺寸；隐藏请求不要求携带新的 bounds。
            this.updateViewBounds(bounds);
        }
        this.view.setVisible(visible);
    }
    /** 把 view 放回隐藏宿主，但保留 takeoverActive，供会话切回后恢复接管。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     */
    async suspendTakeover(mainWindow) {
        if (!this.view || this.view.webContents.isDestroyed()) {
            return;
        }
        log.info('[InnerBrowser] 暂停接管，隐藏真实视图...');
        this.moveToHiddenHost(mainWindow);
    }
    /** 把同一个原生视图从主窗口移回透明宿主，保留页面状态。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     */
    moveToHiddenHost(mainWindow) {
        // 先确保后台宿主可用，创建失败时不提前拆掉当前主窗口上的视图。
        const host = this.ensureHiddenHost();
        // 必须先从主窗口移除，再恢复后台捕获尺寸并挂回透明宿主。
        if (!mainWindow.isDestroyed() && mainWindow.contentView.children.includes(this.view)) mainWindow.contentView.removeChildView(this.view);
        this.updateViewBounds({
            // 相对于后台宿主内容区的横向起点。
            x: 0,
            // 相对于后台宿主内容区的纵向起点。
            y: 0,
            // 后台网页按主显示器工作区宽度绘制。
            width: this.maxSize.width,
            // 后台网页按主显示器工作区高度绘制。
            height: this.maxSize.height
        });
        if (!host.contentView.children.includes(this.view)) host.contentView.addChildView(this.view);
        // 后台页面继续渲染；不能沿用主窗口中的临时隐藏标记。
        this.view.setVisible(true);
    }
    /** 截取已解析 guest 的当前视口，并在截图前后确认操作未取消。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     * @param assertActive 检查固定网页及布局仍有效的回调，失效时抛出异常。
     */
    async captureCurrentViewport(contents, assertActive) {
        const view = this.view;
        assertActive();
        const hasFileDialog = await view.webContents.executeJavaScript("Boolean(document.querySelector('.fdm-dialog'))");
        assertActive();
        const captureContents = hasFileDialog ? view.webContents : contents;
        const image = await captureContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
        assertActive();
        return image;
    }
    /** 结束接管：保留原生视图，清除状态并通知 renderer。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     */
    async endTakeover(mainWindow) {
        log.info('[InnerBrowser] 结束接管...');
        if (!this.view || this.view.webContents.isDestroyed()) {
            throw new Error('WebContentsView 不存在');
        }
        // 先完成输入控制状态切换再通知界面；结束接管本身不迁移或销毁原生视图。
        await this.display.endManual();
        mainWindow.webContents.send(INNER_BROWSER_REQUEST_MANUAL_TAKEOVER_CHANNEL, this.windowId, false);
    }
    /** 向主 renderer 推送当前会话的人工接管状态。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     */
    noticeManual(mainWindow) {
        log.info("[InnerBrowser] 收到同步人工接管状态的指令");
        // 推送状态机当前策略推导的按钮状态，不因收到通知就强制进入人工接管。
        const state = this.display.changed();
        mainWindow.webContents.send(INNER_BROWSER_REQUEST_MANUAL_TAKEOVER_CHANNEL, this.windowId, state.takeoverButtonVisible);
        return state;
    }
    /** 清除所有存活 guest 的设备尺寸覆盖，恢复真实视图布局。
     * 无入参。
     */
    async clearDeviceMetrics() {
        for (const contentsId of this.webviewContentsMap.keys()) {
            const contents = webContents.fromId(contentsId);
            // 只对已连接 debugger 的存活网页清理，不能为了清理临时建立新的调试连接。
            if (contents && !contents.isDestroyed() && contents.debugger.isAttached()) {
                await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
            }
        }
    }
    /** 向主 renderer 推送普通、放大或自动布局状态。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     * @param windowStatus 渲染层请求的扩大或恢复窗口状态。
     */
    enlargeWindow(mainWindow, windowStatus) {
        log.info("[InnerBrowser] 收到在接管状态下的放大指令", windowStatus);
        // 这里只发送布局意图；实际边界由渲染层测量后通过展示 IPC 回传。
        mainWindow.webContents.send(INNER_BROWSER_REQUEST_ENLARGE_WINDOW_CHANNEL, this.windowId, windowStatus);
    }
    /** 将自动化过程消息定向发送到当前会话。
     * @param msg 要发送给浏览器界面的消息文本。
     * @param mainWindow 用于挂载浏览器视图或发送消息的桌面主窗口。
     */
    sendMessage(msg, mainWindow) {
        log.info("[InnerBrowser] 收到发送消息的指令的指令", msg);
        // 主窗口与浏览器外壳各自展示同一会话的过程消息，分别通知两个渲染位置。
        mainWindow.webContents.send(INNER_BROWSER_THINKING_MESSAGE_CHANNEL, this.windowId, msg);
        if (this.view && !this.view.webContents.isDestroyed()) {
            this.view.webContents.send(INNER_BROWSER_THINKING_MESSAGE_CHANNEL, this.windowId, msg);
        }
    }
    /** 更新当前窗口下载目录，并同步到 Electron session。
     * @param downloadDirectory 下载文件的目标目录；null 表示让用户选择。
     */
    setDownloadDirectory(downloadDirectory) {
        this.downloadDirectory = downloadDirectory;
        if (downloadDirectory && this.view && !this.view.webContents.isDestroyed()) {
            // null 不回写 session 默认路径；无固定目录时由 will-download 暂停并询问用户。
            this.view.webContents.session.setDownloadPath(downloadDirectory);
        }
    }
    /** 生成不覆盖磁盘文件和进行中下载的目标路径。
     * @param downloadDirectory 下载文件的目标目录；null 表示让用户选择。
     * @param filename 服务端提供的下载文件名，重名时生成可用路径。
     */
    getAvailableDownloadPath(downloadDirectory, filename) {
        const extension = extname(filename);
        const name = basename(filename, extension);
        let savePath = join(downloadDirectory, filename);
        let suffix = 1;
        // 同时检查磁盘、临时路径 id 和最终目标，覆盖进行中下载尚未落盘的情况。
        while (existsSync(savePath) || this.activeDownloads.has(savePath) ||
            Array.from(this.activeDownloads.values()).some(download => download.destinationPath === savePath)) {
            savePath = join(downloadDirectory, `${name} (${suffix})${extension}`);
            suffix += 1;
        }
        return savePath;
    }
    /** 将临时下载文件移动到用户选择的最终目录。
     * @param sourcePath 下载临时文件的当前完整路径。
     * @param destinationPath 用户确认保存的最终文件路径。
     */
    moveDownload(sourcePath, destinationPath) {
        try {
            renameSync(sourcePath, destinationPath);
        }
        catch (error) {
            // 下载临时目录和用户目录可能跨磁盘，EXDEV 时退化为复制后删除。
            if (error?.code !== 'EXDEV') {
                throw error;
            }
            copyFileSync(sourcePath, destinationPath);
            // force 允许源临时文件已消失，其他删除错误仍向上传递。
            rmSync(sourcePath, { force: true });
        }
    }
    /** 确认保存或取消后，统一处理文件、索引和通知；移动失败时保留源文件与记录。
     * @param downloadId 会话内下载任务的唯一标识。
     * @param state 当前事件或任务要发布的状态值。
     */
    finishDownload(downloadId, state) {
        const download = this.activeDownloads.get(downloadId);
        if (!download) return;
        // 直接写入最终路径的任务无需移动；等待选目录的任务则以 downloadId 作为临时路径。
        if (state === 'completed' && download.destinationPath !== downloadId) {
            this.moveDownload(downloadId, download.destinationPath);
        }
        else if (state !== 'completed' && download.destinationPath !== downloadId) {
            // 非成功终态只清理临时路径，不删除已经直接写入目标位置的文件。
            // force 只忽略文件不存在，不吞掉权限或磁盘错误。
            rmSync(downloadId, { force: true });
        }
        // 文件处理成功后才删除索引并通知；移动失败时保留记录供重新选择目录。
        this.activeDownloads.delete(downloadId);
        download.sendUpdate(state);
    }
    /**
     * 本次目录不修改固定设置；已完成的文件直接保存，其余任务继续接收后保存。
     * DownloadItem 仍写入最初的 savePath，完成后由 done 回调移动到 destinationPath。
     * @param downloadId 会话内下载任务的唯一标识。
     * @param downloadDirectory 下载文件的目标目录；null 表示让用户选择。
     */
    resumeDownload(downloadId, downloadDirectory) {
        const download = this.activeDownloads.get(downloadId);
        // 已清理的任务或重复提交不能再次保存。
        if (!download || download.destinationPath) {
            return false;
        }
        const filename = download.filename;
        // 先写入内存目标再 resume，done 回调才能知道是否需要移动临时文件。
        download.destinationPath = this.getAvailableDownloadPath(downloadDirectory, filename);
        download.filename = basename(download.destinationPath);
        try {
            if (download.completed) {
                // 网络接收可能早于目录选择完成；此时直接移动现有文件，无需再次恢复下载。
                this.finishDownload(downloadId, 'completed');
            }
            else {
                download.item.resume();
            }
        }
        catch (error) {
            // 恢复或移动失败时保留等待目录状态，允许用户重新选择。
            download.destinationPath = null;
            download.filename = filename;
            // 若任务已在 resume 期间结束，不再向 UI 补发暂停状态覆盖终态。
            if (this.activeDownloads.get(downloadId) === download) {
                download.sendUpdate('paused');
            }
            throw error;
        }
        // 部分下载恢复后没有立即触发 updated，需主动同步真实状态，让列表和动画及时更新。
        // resume 也可能同步触发 done；仅对仍在活动索引中的同一任务发送，避免覆盖终态。
        if (this.activeDownloads.get(downloadId) === download) {
            download.sendUpdate(download.item.isPaused() ? 'paused' : download.item.getState());
        }
        return true;
    }
    /**
     * 统一管理 UI/CDP 下载的保存路径、进度推送和终态清理。
     * 普通 UI 下载开启询问：先暂停并显示列表记录，选目录后恢复，完成时移动临时文件。
     * CDP 依次使用显式目录、有效固定目录和系统下载目录；手动下载无固定目录时使用网页目录框。
     * 取消或销毁时停止未结束的任务；已接收完成的待选文件直接清理。
     * @param browserSession 安装下载拦截器的 Electron session。
     */
    interceptDownloads(browserSession) {
        /** 为本次下载确定保存策略，并跟踪进度、目录确认及终态清理。
         * @param event 本次 Electron 事件，包含发送方或事件取消能力。
         * @param item Electron 原生下载任务，生命周期由本对象管理。
         * @param downloadContents 发起下载的网页 webContents。
         */
        const handleDownload = (event, item, downloadContents) => {
            // 下载的开始、进度及结束均续期，结束后仍保留完整的空闲窗口。
            this.recordActivity();
            // CDP WebSocket 连接通过同进程事件同步提供一次性下载路径。
            // 监听器回填 allowed（是否允许）、downloadPath（目标目录）及 consumeDownloadPath（消费一次性目录）。
            const cdpBehavior = {};
            // emit 为同步调用；监听器会在 will-download 返回前填充该对象。
            downloadContents?.emit(DOWNLOAD_BEHAVIOR_EVENT, cdpBehavior);
            const cdpDownload = cdpBehavior.allowed === true;
            // 仅保留服务端文件名的最后一段，避免将其中的目录部分拼进保存路径。
            const filename = basename(item.getFilename());
            const url = item.getURL();
            let downloadDirectory = cdpBehavior.downloadPath ?? this.downloadDirectory;
            let savePath;
            try {
                // 自动化显式指定的目录允许创建；历史固定目录已失效时不再继续使用它。
                // recursive 允许为自动化显式指定的路径创建多级目录。
                if (cdpBehavior.downloadPath) mkdirSync(downloadDirectory, { recursive: true });
                if (downloadDirectory && (!existsSync(downloadDirectory) || !statSync(downloadDirectory).isDirectory())) {
                    downloadDirectory = null;
                }
                // CDP 或普通下载关闭询问时，使用系统下载目录兜底。
                // 普通下载开启询问时，先写临时目录等待用户选择。
                downloadDirectory ??= (cdpDownload || this.downloadDirectory)
                    ? app.getPath('downloads')
                    : join(app.getPath('temp'), 'mobilework-downloads');
                // recursive 确保最终采用的系统下载目录或下载临时目录存在。
                mkdirSync(downloadDirectory, { recursive: true });
                savePath = this.getAvailableDownloadPath(downloadDirectory, filename);
                item.setSavePath(savePath);
            }
            catch (error) {
                // will-download 返回前必须选好保存路径，准备失败就取消本次原生下载。
                event.preventDefault();
                log.error('[InnerBrowser] Failed to prepare download:', error);
                return;
            }
            // 只有普通下载开启了询问，才等待用户选择保存位置。
            const pendingDirectory = !cdpDownload && !this.downloadDirectory;
            // CDP 指定目录只消费一次，防止后续无关下载沿用旧路径。
            cdpBehavior.consumeDownloadPath?.();
            // 只缓存本任务最后实际推送的快照，用于去重；不是持久化下载记录或文件缓存。
            let lastUpdate = null;
            let cdpStarted = false;
            const download = {
                // Electron 原始下载任务。
                item,
                // 用户移除后停止向 UI 推送，但仍等待 done 做资源清理。
                dismissed: false,
                // 原生接收是否成功完成；为 true 时仍可能等待用户选择最终目录。
                completed: false,
                // 已接收字节数；done 后冻结，供稍后的目录确认与终态通知复用。
                receivedBytes: item.getReceivedBytes(),
                // 原生任务报告的总字节数；未知大小时不据此计算百分比。
                totalBytes: item.getTotalBytes(),
                // UI 展示名；选择最终目录后可能因重名而变化。
                filename: pendingDirectory ? filename : basename(savePath),
                // null 是等待目录的判断依据，恢复、关闭取消和 done 清理共用它，不另设状态标记。
                destinationPath: pendingDirectory ? null : savePath,
                // 初始、恢复、进度和终态共用同一投影及去重规则。
                sendUpdate: (state) => {
                    // done 已冻结最终字节数；之后的目录确认只更新保存状态，不再读取原生任务。
                    if (!download.completed) {
                        download.receivedBytes = item.getReceivedBytes();
                        download.totalBytes = item.getTotalBytes();
                    }
                    if (cdpDownload) {
                        if (download.destinationPath && !cdpStarted) {
                            // 确定目标路径后只发一次开始事件，即使后续多次推送进度也不重复。
                            cdpStarted = true;
                            downloadContents.emit(DOWNLOAD_EVENT, 'Browser.downloadWillBegin', {
                                // url 为下载来源；suggestedFilename 为原始文件名；filePath 为已确定的保存路径。
                                url, suggestedFilename: filename, filePath: download.destinationPath,
                            });
                        }
                        if (state === 'completed') {
                            downloadContents.emit(DOWNLOAD_EVENT, 'Browser.downloadProgress', {
                                // totalBytes 是完成时冻结的总字节数；filePath 是最终保存路径。
                                totalBytes: download.totalBytes, filePath: download.destinationPath,
                            });
                        }
                        else if (state === 'cancelled') {
                            downloadContents.emit(DOWNLOAD_EVENT, 'Browser.downloadCanceled', {
                                // 尚未选择目录时使用临时路径关联被取消的下载。
                                filePath: download.destinationPath ?? savePath,
                            });
                        }
                    }
                    // 视图消失或任务被移除后只停止通知，done 的资源清理仍独立执行。
                    if (download.dismissed || !this.view || this.view.webContents.isDestroyed()) {
                        return;
                    }
                    const update = {
                        // UI 始终使用初始 savePath 关联同一下载，最终重命名不改变任务 id。
                        id: savePath,
                        // 当前显示文件名，可能因目标目录重名处理而改变。
                        filename: download.filename,
                        // 已接收字节数，完成后保持原生任务结束时的值。
                        receivedBytes: download.receivedBytes,
                        // 总字节数；未知大小时由接收字节数驱动更新，不计算百分比。
                        totalBytes: download.totalBytes,
                        // 本次投影的下载状态，包含进行、暂停、完成和取消。
                        state,
                    };
                    // 只过滤元信息相同的连续 progressing；暂停、恢复、终态及大小/文件名变化必须送达。
                    if (state === 'progressing' && lastUpdate?.state === state &&
                        lastUpdate.totalBytes === update.totalBytes && lastUpdate.filename === update.filename) {
                        // 已知大小按整数百分比节流；未知大小按已接收字节去重，不伪造百分比。
                        // 未知大小若统一计算为 -1，会误把全部 progressing 当成重复，直到完成才显示文件。
                        const unchanged = update.totalBytes > 0
                            ? Math.floor(update.receivedBytes * 100 / update.totalBytes) ===
                                Math.floor(lastUpdate.receivedBytes * 100 / update.totalBytes)
                            : update.receivedBytes === lastUpdate.receivedBytes;
                        if (unchanged) return;
                    }
                    lastUpdate = update;
                    this.view.webContents.send(INNER_BROWSER_DOWNLOAD_UPDATED_CHANNEL, update);
                },
            };
            // savePath 同时是下载生命周期的稳定 id，即使完成时文件会移动到 destinationPath。
            this.activeDownloads.set(savePath, download);
            item.on('updated', (_event, state) => {
                this.recordActivity();
                // 等待目录期间不报告进度，防止 UI 把暂停任务误判为已开始保存。
                if (!download.destinationPath) {
                    return;
                }
                const downloadState = item.isPaused() ? 'paused' : state;
                download.sendUpdate(downloadState);
            });
            item.once('done', (_event, state) => {
                this.recordActivity();
                download.receivedBytes = item.getReceivedBytes();
                download.totalBytes = item.getTotalBytes();
                download.completed = state === 'completed';
                // 文件已接收但用户尚未选目录时保留临时文件和索引，等待确认后再完成保存。
                if (download.completed && !download.destinationPath && !download.dismissed) return;
                try {
                    this.finishDownload(savePath, download.dismissed ? 'cancelled' : state);
                }
                catch (error) {
                    log.error('[InnerBrowser] Failed to finish download:', error);
                    if (download.completed && !download.dismissed) {
                        // 移动失败不丢弃已接收文件，恢复待选目录状态并重新打开目录选择器。
                        download.destinationPath = null;
                        download.filename = filename;
                        download.sendUpdate('paused');
                        if (this.view && !this.view.webContents.isDestroyed()) {
                            this.view.webContents.send(INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL, savePath);
                        }
                    }
                }
            });
            // 先安装 updated/done，再显示初始记录和请求选目录，避免恢复或取消时漏掉生命周期事件。
            // 等待目录的任务只显示 paused；不能等待首个 progressing，否则弹框期间列表没有记录。
            if (pendingDirectory) item.pause();
            // pause 可能同步触发终态清理，任务仍在索引中才继续发送初始通知。
            if (!this.activeDownloads.has(savePath)) return;
            download.sendUpdate(pendingDirectory ? 'paused' : 'progressing');
            if (pendingDirectory && this.view && !this.view.webContents.isDestroyed()) {
                this.view.webContents.send(INNER_BROWSER_DOWNLOAD_DIRECTORY_CHANNEL, savePath);
            }
        };
        browserSession.on('will-download', handleDownload);
        this.view.webContents.once('destroyed', () => {
            // session 持久化时间长于 view；解绑旧监听，防止重建外壳后重复接管同一次下载。
            browserSession.off('will-download', handleDownload);
            for (const [downloadId, download] of [...this.activeDownloads]) {
                if (!download.destinationPath) this.cancelDownload(downloadId);
            }
        });
    }
    /**
     * 弹框取消、列表移除及销毁前取消共用的任务取消入口。
     * 已完成的待选任务直接清理，其余任务由 done 清理；false 表示任务已不在索引中。
     * @param downloadId 会话内下载任务的唯一标识。
     */
    cancelDownload(downloadId) {
        const download = this.activeDownloads.get(downloadId);
        if (!download) {
            return false;
        }
        this.recordActivity();
        // 必须先停止通知再 cancel，因为 cancel 可能同步触发 done，避免已移除的 UI 记录再次出现。
        // 已完成任务不会再次触发 done，必须在这里清理。
        download.dismissed = true;
        if (download.completed) this.finishDownload(downloadId, 'cancelled');
        else download.item.cancel();
        return true;
    }
    /** 接收 guest 的确认框请求，转交外壳并保留一次性应答回调。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     */
    interceptPageDialogs(contents) {
        // Electron 35 的私有回调入口；升级后由桌面回归验证，不能与系统处理器同时运行。
        const handlers = contents.listeners('-run-dialog');
        if (handlers.length !== 1) {
            throw new Error('当前桌面版本的网页弹框处理器不兼容');
        }
        const nativeHandler = handlers[0];
        // 保留原处理器供未接管的弹框类型使用；alert/confirm 改由 browser.html 展示。
        contents.removeListener('-run-dialog', nativeHandler);
        contents.on('-run-dialog', (info, callback) => {
            if (info.dialogType !== 'alert' && info.dialogType !== 'confirm') {
                nativeHandler(info, callback);
                return;
            }
            const requestId = randomUUID();
            // 先保存一次性原生回调再通知外壳，用户应答时以 requestId 找回具体请求。
            // webContentsId 关联发起网页，供导航或关闭时清理；callback 保存一次性原生应答能力。
            this.pendingPageDialogs.set(requestId, {webContentsId: contents.id, callback});
            this.view.webContents.send(INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL, {
                // requestId 关联应答；webContentsId 标识发起弹框的网页。
                requestId, webContentsId: contents.id,
                // type 为 alert 或 confirm；message 为网页提交的提示文本。
                type: info.dialogType, message: info.messageText,
            });
        });
        /** guest 取消弹框或销毁时，拒绝其全部待应答请求。
         * 无入参。
         */
        const cancel = () => this.cancelPageDialogs(contents.id);
        contents.on('-cancel-dialogs', cancel);
        contents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
            // 只有主文档被替换才关闭旧弹框；子框架导航和页内跳转不取消当前提示。
            if (isMainFrame && !inPlace) cancel();
        });
        contents.once('destroyed', cancel);
    }
    /** 消费指定确认框的一次性回调，重复应答不会再次执行。
     * @param requestId 待处理网页弹框的请求标识。
     * @param accepted 用户是否确认网页弹框。
     */
    answerPageDialog(requestId, accepted) {
        const pending = this.pendingPageDialogs.get(requestId);
        if (!pending) throw browserDisplayError('closed', '网页提示已关闭。');
        this.recordActivity();
        // 先消费记录再执行网页回调，防止重复点击或回调重入导致同一弹框应答两次。
        this.pendingPageDialogs.delete(requestId);
        if (this.view && !this.view.webContents.isDestroyed()) {
            // requestId 定位外壳提示；type=closed 通知外壳移除它，不再允许重复应答。
            this.view.webContents.send(INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL, {requestId, type: 'closed'});
        }
        // 当前接管 alert/confirm，不包含文本输入，原生回调的文本结果固定为空。
        pending.callback(accepted, '');
    }
    /** 拒绝指定 guest 或全部 guest 尚未完成的页面确认框。
     * @param webContentsId 限定需要取消弹框的网页标识；省略时取消全部。
     */
    cancelPageDialogs(webContentsId) {
        for (const [requestId, pending] of this.pendingPageDialogs) {
            if (webContentsId === undefined || pending.webContentsId === webContentsId) {
                this.answerPageDialog(requestId, false);
            }
        }
    }
    /** 通过 CDP 截获 guest file input，并把选择请求交给受信任的 browser.html renderer。
     * @param targetContents 本次连接或操作固定的网页 guest。
     */
    interceptFileChooser(targetContents) {
        const targetDebugger = targetContents.debugger;
        try {
            // 文件选择事件属于 Page 域，必须先附加 debugger 才能启用拦截。
            if (!targetDebugger.isAttached()) {
                targetDebugger.attach();
            }
        }
        catch (error) {
            log.error('[InnerBrowser] Failed to attach file chooser debugger:', error);
            return;
        }
        /** 自动化上传优先消费文件选择事件，否则读取 input 属性并交给外壳。
         * @param _event debugger 消息携带的 Electron 事件，当前逻辑不读取。
         * @param method 要执行或检查的 CDP 方法名。
         * @param params 该 CDP 方法的协议参数。
         */
        const onMessage = async (_event, method, params) => {
            if (method !== 'Page.fileChooserOpened' || !Number.isSafeInteger(params?.backendNodeId)) {
                return;
            }
            // 自动化上传可直接消费该请求；未消费时才打开用户文件选择器。
            // EventEmitter.emit 返回“是否存在监听器”，监听器一旦存在就取得本次请求所有权。
            const uploadHandled = targetContents.emit(FILE_UPLOAD_REQUEST_EVENT, params.backendNodeId);
            if (uploadHandled) {
                return;
            }
            let accept = '';
            let directory = false;
            // 区分“属性为空”与“读取失败”，只有失败才执行 DOM 属性回退路径。
            let propertiesRead = false;
            try {
                // resolveNode 可读取 input 的运行时属性，包括 webkitdirectory。
                const { object } = await targetDebugger.sendCommand('DOM.resolveNode', {
                    // 当前文件选择事件对应的原 file input 后端节点。
                    backendNodeId: params.backendNodeId,
                });
                if (object.objectId) {
                    try {
                        const { result } = await targetDebugger.sendCommand('Runtime.callFunctionOn', {
                            // 将刚解析的 input 作为脚本的 this。
                            objectId: object.objectId,
                            // 读取 accept 类型过滤和 directory 目录模式，不修改控件。
                            functionDeclaration: 'function() { return { accept: typeof this.accept === "string" ? this.accept : "", directory: this.webkitdirectory === true }; }',
                            // 按值取回属性对象，避免为结果再分配远程句柄。
                            returnByValue: true,
                        });
                        if (result.value && typeof result.value === 'object') {
                            accept = typeof result.value.accept === 'string' ? result.value.accept : '';
                            directory = result.value.directory === true;
                            propertiesRead = true;
                        }
                    }
                    finally {
                        // resolveNode 创建远程对象，读取完成后立即释放，避免 guest 堆引用泄漏。
                        // objectId 是读取 input 属性时取得的远程句柄。
                        await targetDebugger.sendCommand('Runtime.releaseObject', { objectId: object.objectId });
                    }
                }
            }
            catch (error) {
                log.error('[InnerBrowser] Failed to read file input properties:', error);
            }
            if (!propertiesRead) {
                // 运行时对象不可用时，退回 DOM 属性列表解析 accept/directory。
                try {
                    const result = await targetDebugger.sendCommand('DOM.describeNode', {
                        // 回退仍查询同一个 file input，不重新选择页面节点。
                        backendNodeId: params.backendNodeId,
                        // 只取该节点及属性，不展开子树。
                        depth: 0,
                    });
                    const attributes = result.node?.attributes ?? [];
                    // CDP attributes 以名称、值交替排列；目录模式按属性是否存在判断。
                    for (let index = 0; index < attributes.length; index += 2) {
                        if (attributes[index] === 'accept') {
                            accept = attributes[index + 1] ?? '';
                        }
                        else if (attributes[index] === 'webkitdirectory') {
                            directory = true;
                        }
                    }
                }
                catch (error) {
                    log.error('[InnerBrowser] Failed to read file input attributes:', error);
                }
            }
            // 读取 DOM 的多个 await 期间外壳可能已关闭，不再向失效渲染进程发送请求。
            if (!this.view || this.view.webContents.isDestroyed()) {
                return;
            }
            // 只向承载该 guest 的 browser.html 发送节点信息，不广播到主应用 renderer。
            this.view.webContents.send(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL, {
                // 上传确认时用于复核网页和外壳归属的原生标识。
                webContentsId: targetContents.id,
                // 上传或取消操作必须作用于这个原 file input。
                backendNodeId: params.backendNodeId,
                // CDP 提供的单选或多选文件模式。
                mode: params.mode,
                // 是否为 webkitdirectory 目录上传，独立于多文件模式。
                directory,
                // input 接受的 MIME 类型或扩展名过滤字符串，空串表示未限制。
                accept,
            });
        };
        targetDebugger.on('message', onMessage);
        targetContents.once('destroyed', () => {
            targetDebugger.removeListener('message', onMessage);
        });
        // 先启用 Page 域，再接管系统文件对话框；该拦截在 guest 整个生命周期内保持开启。
        // enableFileChooserOpenedEvent 启用文件选择事件；enabled 接管原生对话框，改由外壳选择器处理。
        targetDebugger.sendCommand('Page.enable', { enableFileChooserOpenedEvent: true })
            .then(() => targetDebugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true }))
            .catch(error => {
                log.error('[InnerBrowser] Failed to intercept file chooser:', error);
            });
    }
    /** 设置适应宽度模式，实际缩放在布局更新或 guest 创建时应用。
     * @param enabled 是否启用当前业务开关。
     */
    setFitWidth(enabled) {
        if (this.fitWidth !== enabled) {
            this.userZoomFactors.clear();
        }
        this.fitWidth = enabled;
    }

    /** 仅缩放网页 guest，保持浏览器控制栏使用原始比例。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     * @param width 当前可用视口宽度，用于计算网页缩放比例。
     */
    applyGuestZoom(contents, width, userInitiated = false) {
        // 以工作区宽度为基准缩放网页；关闭适应宽度时恢复 1 倍，不缩放外壳工具栏。
        const baseFactor = this.fitWidth ? width / this.maxSize.width : 1;
        const factor = baseFactor * (this.userZoomFactors.get(contents.id) ?? 1);
        // 忽略浮点误差，避免同一布局下反复写入缩放因子。
        if (Math.abs(contents.getZoomFactor() - factor) > 0.001) {
            contents.setZoomFactor(factor);
        }

        if (contents.getURL()) {
            // 有页面时撤销 Electron 设备模拟，避免它与网页 zoom 叠加影响实际显示比例。
            contents.disableDeviceEmulation();
        }
        this.notifyZoomFactor(contents.id, contents.getZoomFactor(), userInitiated);
    }

    /** 新标签及导航完成后应用当前缩放模式。
     * @param view 承载 browser.html 的原生视图。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     */
    configureGuestZoom(view, contents) {
        /** 页面仍存活时按当前视图宽度重新应用网页缩放。
         * 无入参。
         */
        const update = (userInitiated = false) => {
            if (!contents.isDestroyed() && !view.webContents.isDestroyed()) {
                this.applyGuestZoom(contents, view.getBounds().width, userInitiated);
            }
        };
        contents.on('zoom-changed', (_event, direction) => {
            const current = contents.getZoomFactor();
            const step = direction === 'in' ? 1.2 : 1 / 1.2;
            const next = Math.min(3, Math.max(0.05, current * step));
            const relative = this.userZoomFactors.get(contents.id) ?? 1;

            this.userZoomFactors.set(contents.id, relative * next / current);
            update(true);
        });
        // 新 guest 立即继承当前模式，后续导航和加载完成时再应用，避免导航重置缩放。
        update();
        contents.on('did-navigate', () => update());
        contents.on('did-finish-load', () => update());
    }
    /** 禁止 guest 自建原生窗口，并把请求转成 browser.html 内部 tab。
     * @param view 承载 browser.html 的原生视图。
     * @param webContents 要安装新窗口策略或诊断监听的网页对象。
     */
    configureGuestWindowOpen(view, webContents) {
        webContents.setWindowOpenHandler((details) => {
            log.info('[InnerBrowser] setWindowOpenHandler called:', details);
            try {
                if (details.url) {
                    // 将网页 window.open/target=_blank 转给 browser.html，由渲染进程创建内部新标签。
                    view.webContents.send(INNER_BROWSER_NEW_TAB_REQUEST_CHANNEL, details.url);
                }
            }
            catch (err) {
                log.error('[InnerBrowser] setWindowOpenHandler 发送消息失败:', err);
                if (!err.message?.includes('ERR_ABORTED') &&
                    !err.message?.includes('GUEST_VIEW_MANAGER')) {
                    log.error('[InnerBrowser] setWindowOpenHandler 发送消息失败:', err);
                }
            }
            // 无论消息转发是否成功都禁止创建原生弹出窗口，标签创建交给外壳处理。
            // action=deny 是 Electron 新窗口处理器的拒绝结果。
            return { action: 'deny' };
        });
        view.webContents.on('did-create-window', (_event, _webContents) => {
            // 正常路径已被 guest 的 deny 拦截；保留此监听仅用于发现异常原生窗口创建。
            log.info('[InnerBrowser] create called:', _webContents);
        });
    }
    /** 保留原有导航错误日志，并忽略 guest 销毁竞态中的已知发送异常。
     * @param webContents 要安装新窗口策略或诊断监听的网页对象。
     */
    configureGuestDiagnostics(webContents) {
        webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
            if (errorCode === -3) { // ERR_ABORTED
                log.info(`[InnerBrowser] 导航已中止 ${validatedURL}（这是正常的）`);
            }
            else {
                log.error(`[InnerBrowser] 加载失败 (${errorCode}): ${errorDescription} ${validatedURL}`);
            }
        });
        // 保存绑定后的原方法，避免覆盖后调用时丢失 webContents 的 this。
        const originalSend = webContents.send.bind(webContents);
        webContents.send = function (channel, ...args) {
            try {
                return originalSend(channel, ...args);
            }
            catch (err) {
                if (err.message?.includes('ERR_ABORTED') || err.message?.includes('GUEST_VIEW_MANAGER')) {
                    // 静默忽略 guest view manager 中止错误。
                    return;
                }
                // 只忽略上述已知销毁竞态，其他发送异常继续抛出，保留调用方的错误处理。
                throw err;
            }
        };
    }
    /** 为会话安装证书、下载和请求头策略。
     * @param mySession 当前浏览器 guest 使用的持久化 session。
     * @param sessionPartition 网页持久化分区名称，用于配置同一分区的会话策略。
     */
    configureBrowserSession(mySession, sessionPartition) {
        this.certificateTrust = createCertificateTrust({
            // app 提供证书事件入口；targetSession 将信任例外限制在当前会话分区。
            app, targetSession: mySession,
            // 将证书状态变化定向发布给该 guest 对应的外壳标签。
            onStateChanged: (guestId, state) => this.notifyCertificateState(guestId, state),
        });
        this.interceptDownloads(mySession);
        // 外壳和 guest 共用 partition，因此在 session 层统一补齐浏览器请求头。
        mySession.webRequest.onBeforeSendHeaders((details, callback) => {
            const headers = details.requestHeaders || {};
            // 统一覆盖语言和 Client Hints，使 UA 与服务端收到的平台信息保持一致。
            headers['Accept-Language'] = 'zh-CN,zh;q=0.9,en;q=0.8';
            headers['Sec-CH-UA'] = `"Not_A Brand";v="8", "Chromium";v="${INNER_BROWSER_CHROME_VERSION}", "Google Chrome";v="${INNER_BROWSER_CHROME_VERSION}"`;
            headers['Sec-CH-UA-Mobile'] = '?0';
            headers['Sec-CH-UA-Platform'] = '"Windows"';
            headers['Sec-CH-UA-Platform-Version'] = '"10.0.0"';
            headers['Sec-CH-UA-Arch'] = '"x86"';
            headers['Sec-CH-UA-Model'] = '""';
            headers['Sec-CH-UA-Full-Version'] = `"${INNER_BROWSER_CHROME_VERSION}"`;
            // requestHeaders 替换本次实际发送的请求头，保留原头并覆盖浏览器身份字段。
            callback({ requestHeaders: headers });
        }, {
            // urls 表达 HTTP/HTTPS 页面请求的匹配范围。
            urls: ['*://*/*']
        });
        log.info('[InnerBrowser] Session request headers optimized');
    }
    /** 创建承载 browser.html 的 WebContentsView，并为其后续附加的 guest 配置边界能力。
     * @param initialUrl 首次创建时要加载的地址，默认使用空白页。
     */
    createView(initialUrl) {
        // 外层 view 只运行受控 browser.html；实际网页运行在其内部的 <webview> guest。
        let view = new WebContentsView({
            // browser.html 外壳的运行配置；外部网页随后附加为独立 guest。
            webPreferences: {
                preload: join(__dirname, '../preload.mjs'), // 为浏览器外壳加载受控 IPC 桥。
                // preload 根据角色只暴露浏览器专用 IPC，避免获得普通主窗口桥接能力。
                additionalArguments: ['--mobilework-preload-role=browser'],
                // 外壳页面不直接暴露 Node.js API，仅经 preload 使用受控能力。
                nodeIntegration: false,
                // 隔离外壳页面脚本与 preload 上下文。
                contextIsolation: true,
                webviewTag: true, // 对 <webview> 支持至关重要
                // browser.html 需要非沙箱 preload 和 webviewTag；外部网页仍位于独立 guest。
                sandbox: false,
                // 后台仍保持绘制和计时，供自动化及画面捕获使用。
                backgroundThrottling: false,
                // 同一会话的 browser.html 与所有 guest 共享 Cookie、缓存和下载 session。
                partition: `persist:custom-session-${this.windowId}`,
                // 使用原生 WebContentsView 绘制，不走离屏画面输出。
                offscreen: false,
                //支持插件
                plugins: true,
                // 保留同源策略等网页安全检查。
                webSecurity: true,
                // HTTPS 页面不允许执行不安全的主动内容。
                allowRunningInsecureContent: false,
                // 启用 WebRTC（真实浏览器行为）
                // disableBlinkFeatures: 'PeerConnection', // 注释掉以启用 WebRTC
                // 模拟真实 Chrome 的 JavaScript 环境
                enableWebSQL: true,
                // 开启编辑区域拼写检查。
                spellcheck: true,
            }
        });
        this.view = view;
        // 外壳覆盖标签栏等操作；各网页 guest 在附加时分别安装监听。
        this.watchActivity(view.webContents);
        view.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
            if (isMainFrame) {
                this.startupReady = false;
                if (!_inPlace) this.cancelPageDialogs();
            }
        });
        view.webContents.once('destroyed', () => {
            this.cancelPageDialogs();
        });
        view.webContents.on('render-process-gone', () => this.cancelPageDialogs());
        view.webContents.on('did-start-loading', () => {
            view.setVisible(false);
            this.display.resetInput();
        });
        log.info('[InnerBrowser] Window bounds:', this.maxSize.width, 'x', this.maxSize.height);
        // 后台捕获使用完整工作区分辨率，直接显示时使用渲染层提供的区域。
        view.setBounds({
            // 初始视图相对于宿主内容区的横向起点。
            x: 0,
            // 初始视图相对于宿主内容区的纵向起点。
            y: 0,
            // 首次后台绘制采用主显示器工作区宽度。
            width: this.maxSize.width,
            // 首次后台绘制采用主显示器工作区高度。
            height: this.maxSize.height
        });
        // 设置真实的 Chrome User-Agent
        view.webContents.setUserAgent(INNER_BROWSER_USER_AGENT);
        log.info('[InnerBrowser] User-Agent set to:', INNER_BROWSER_USER_AGENT);
        // 配置 Session 级别的请求头优化
        // 每个会话独立持久化 cookie/cache，避免登录态跨会话串用。
        const sessionPartition = `persist:custom-session-${this.windowId}`;
        const mySession = session.fromPartition(sessionPartition);
        // 证书、下载和请求头都绑定 session，自动覆盖后续创建的全部 guest。
        this.configureBrowserSession(mySession, sessionPartition);
        view.webContents.on('will-attach-webview', (event, preferences, params) => {
            // 在 guest 创建前阻止更换会话分区或注入 preload，不能等附加完成后才校验。
            if (params.partition !== sessionPartition || params.preload || preferences.preload) {
                event.preventDefault();
                return;
            }
            preferences.preload = join(__dirname, 'guest-preload.cjs');
            // 即使渲染层传入了其他偏好，也强制让外部网页禁用 Node 并启用隔离与沙箱。
            preferences.nodeIntegration = false;
            preferences.nodeIntegrationInSubFrames = false;
            preferences.contextIsolation = true;
            preferences.sandbox = true;
            preferences.webSecurity = true;
            preferences.allowRunningInsecureContent = false;
        });
        //view.webContents.openDevTools({ mode: 'detach' });
        view.webContents.once('did-navigate', () => {
            this.updateViewBounds(view.getBounds());
        });
        view.webContents.on('leave-html-full-screen', () => {
            log.info('[InnerBrowser] 退出全屏');
            // 退出全屏时，bounds 将由渲染进程更新
            // 此处无需操作，让正常的 bounds 更新流程处理即可
        });
        // 处理来自 <webview>（guest 页面）内部的新窗口请求
        view.webContents.on('did-attach-webview', (_event, webContents) => {
            this.recordActivity();
            this.watchActivity(webContents);
            this.certificateTrust.registerGuest(webContents);
            // 只移除启动空地址，保留真正的空白页及全部有效历史。
            webContents.once('dom-ready', () => {
                const history = webContents.navigationHistory;
                if (
                    history.getActiveIndex() > 0 &&
                    history.getEntryAtIndex(0).url === ''
                ) {
                    history.removeEntryAtIndex(0);
                }
            });
            // 每次新 tab 都会附加新的 guest，必须逐个配置 UA、缩放、上传和弹窗策略。
            log.info('[InnerBrowser] Attached, configuring guest...');
            // 为 webview 设置与主窗口相同的 User-Agent
            webContents.setUserAgent(INNER_BROWSER_USER_AGENT);
            this.configureGuestZoom(view, webContents);
            this.interceptFileChooser(webContents);
            this.interceptPageDialogs(webContents);
            // 监听 webContents 销毁事件，清理映射关系
            webContents.on('destroyed', () => {
                // CDP discovery 只读取存活映射，guest 销毁时必须同步移除。
                this.webviewContentsMap.delete(webContents.id);
                this.userZoomFactors.delete(webContents.id);
                log.info(`[InnerBrowser] 清理映射: webContentsId=${webContents.id} (已销毁)`);
            });
            this.configureGuestWindowOpen(view, webContents);
            this.configureGuestDiagnostics(webContents);
        });
        // 闭包固定本次创建的 view，销毁时不会误移除后来替换的实例。
        this.removeViewFn = () => {
            if (!view) {
                return;
            }
            const hostWindow = this.window;
            const contents = view.webContents;
            try {
                try {
                    if (hostWindow && !hostWindow.isDestroyed() && hostWindow.contentView.children.includes(view)) {
                        hostWindow.contentView.removeChildView(view);
                    }
                }
                finally {
                    // 从宿主移除失败仍需关闭网页；关闭开发工具失败也不能跳过 contents.close。
                    if (contents && !contents.isDestroyed()) {
                        log.info(`[InnerBrowser] 销毁视图 ${this.windowId} 的 webContents`);
                        try {
                            contents.closeDevTools();
                        }
                        finally {
                            contents.close();
                        }
                    }
                }
            }
            catch (error) {
                log.error('[InnerBrowser] 销毁浏览器视图失败:', error);
            }
            finally {
                // 清理成功或异常后都断开旧视图与回调引用，使重复销毁不会再次操作原生对象。
                this.view = null;
                this.removeViewFn = () => { };
                this.setTakeoverOverlayVisible = (_visible) => { };
            }
        };
        this.setTakeoverOverlayVisible = (visible) => {
            // 浮层属于 browser.html，原生 view 自身不创建额外控制窗口。
            view.webContents.send(INNER_BROWSER_TAKEOVER_OVERLAY_VISIBILITY_CHANNEL, visible);
        };
        // 加载 URL 并进行错误处理以防止 ERR_ABORTED 崩溃
        try {
            view.webContents.loadURL(this.getBrowserUrl(this.windowId, initialUrl)).catch((err) => {
                if (err.code === 'ERR_ABORTED') {
                    // 忽略中止错误 - 当导航被取消时发生（例如快速切换标签页）
                    log.info(`[InnerBrowser] 导航已中止（这是正常的）`);
                }
                else {
                    log.error(`[InnerBrowser] 加载时出错:`, err);
                }
            });
        }
        catch (e) {
            log.error(`[InnerBrowser] `, e);
        }
    }
    /** 生成 browser.html 地址，并通过 query 注入会话 id 与首个 tab 地址。
     * @param viewId 要操作的会话浏览器标识。
     * @param targetUrl 要作为查询参数传给 browser.html 的初始地址。
     */
    getBrowserUrl(viewId, targetUrl) {
        // 开发环境走 Vite，打包环境走 app-dist；query 参数是 renderer 初始化的唯一输入。
        const configuredShellUrl = process.env['MOBILEWORK_ELECTRON_START_URL']?.trim() || process.env['ELECTRON_START_URL']?.trim();
        // 三个来源依次对应：打包资源、Vite 开发服务、预构建的本地 dist。
        const browserDocumentUrl = app.isPackaged
            ? pathToFileURL(join(process.resourcesPath, 'app-dist', 'src/react-app/domains/browser/browser.html')).href
            : configuredShellUrl
                ? new URL('/src/react-app/domains/browser/browser.html', configuredShellUrl).href
                : pathToFileURL(join(__dirname, '../../../app/dist/src/react-app/domains/browser/browser.html')).href;
        const browserUrl = new URL(browserDocumentUrl);
        browserUrl.searchParams.set('viewId', viewId);
        browserUrl.searchParams.set('initialUrl', targetUrl);
        return browserUrl.href;
    }
    /** 等待任意或指定 tab 的 guest 映射发布，超时不重试。
     * @param tabId 浏览器外壳分配的标签页标识。
     * @param timeoutMs 等待完成的最长时间，单位毫秒。
     */
    waitForWebviewTarget(tabId = null, timeoutMs = 3_000) {
        /** 无标签参数时接受任一已登记 guest，否则只匹配指定标签。
         * 无入参。
         */
        const matches = () => Array.from(this.webviewContentsMap.values())
            .some((mappedTabId) => tabId === null || mappedTabId === tabId);
        // 已登记目标直接返回，避免错过发生在本次调用之前的 targetCreated 事件。
        if (matches()) {
            return Promise.resolve(true);
        }
        const eventSource = this.view?.webContents;
        if (!eventSource || eventSource.isDestroyed()) {
            return Promise.resolve(false);
        }
        return new Promise((resolve) => {
            /** 等待完成时一并移除定时器和 target 监听。
             * @param ready 是否已等到匹配目标；超时为 false。
             */
            const finish = (ready) => {
                clearTimeout(timer);
                eventSource.removeListener(TARGET_CREATED_EVENT, onTargetCreated);
                resolve(ready);
            };
            /** 仅由匹配标签的新 guest 唤醒当前等待。
             * @param createdTabId 刚完成登记的标签页标识。
             */
            const onTargetCreated = (createdTabId) => {
                if (tabId === null || createdTabId === tabId) finish(true);
            };
            const timer = setTimeout(() => finish(false), timeoutMs);
            eventSource.on(TARGET_CREATED_EVENT, onTargetCreated);
            // 安装监听后再查一次映射，覆盖初次查询与订阅之间目标已登记的情况。
            if (matches()) finish(true);
        });
    }
    /** 维护 tabId 与 guest WebContents 的动态关联，并向已连接 CDP 客户端发布 target 事件。
     * @param tabId 浏览器外壳分配的标签页标识。
     * @param targetContents 本次连接或操作固定的网页 guest。
     */
    registerWebviewTarget(tabId, targetContents) {
        if (!Number.isSafeInteger(tabId) || tabId <= 0 || !this.view || this.view.webContents.isDestroyed()) {
            return false;
        }
        if (targetContents === null) {
            // 一个 tab 可能更换过 guest id，关闭时删除所有指向该 tab 的旧映射。
            // 只有真实移除了映射才续期，重复状态同步不能让后台实例永久存活。
            let removed = false;
            for (const [contentsId, mappedTabId] of this.webviewContentsMap) {
                if (mappedTabId === tabId) {
                    this.webviewContentsMap.delete(contentsId);
                    removed = true;
                }
            }
            if (removed) this.recordActivity();
            // 映射删除后再发事件，监听方重新查询时不会看到失效 target。
            this.view.webContents.emit(TARGET_DESTROYED_EVENT, tabId);
            return true;
        }
        // 首次绑定和 did-attach 可能上报同一目标，重复登记直接成功返回。
        if (this.webviewContentsMap.get(targetContents.id) === tabId) {
            return true;
        }
        const alreadyMapped = Array.from(this.webviewContentsMap.values()).includes(tabId);
        // 新标签或 guest 替换算活动，相同映射已在上方直接返回。
        this.recordActivity();
        // 同一 tab 重建 guest 时移除旧 webContentsId，只保留最新实例。
        for (const [contentsId, mappedTabId] of this.webviewContentsMap) {
            if (mappedTabId === tabId && contentsId !== targetContents.id) {
                this.webviewContentsMap.delete(contentsId);
            }
        }
        this.webviewContentsMap.set(targetContents.id, tabId);
        this.notifyZoomFactor(targetContents.id, targetContents.getZoomFactor());
        if (this.certificateTrust) {
            // 证书状态可能在映射建立前就已变化，登记新 guest 后补发其当前状态。
            this.notifyCertificateState(targetContents.id, this.certificateTrust.getState(targetContents.id));
        }
        log.info(`[InnerBrowser] 建立映射: tabId=${tabId} -> webContentsId=${targetContents.id}`);
        // 同一 tab 更换 guest id 时只更新映射，不重复发布 targetCreated。
        if (!alreadyMapped) {
            this.view.webContents.emit(TARGET_CREATED_EVENT, tabId, targetContents);
        }
        return true;
    }
    /** 从 browser.html 获取当前活动 tabId。
     * 无入参。
     */
    async getActiveTabId() {
        // type=get-active 仅查询活动标签，不改变选择，也不作为用户活动续期。
        return this.requestTabCommand({ type: 'get-active' });
    }
    /** 按标签栏顺序列出页签，标题读取对应网页的原生对象。
     * 无入参。
     */
    async listTabs() {
        const tabIds = await this.requestTabCommand({ type: 'list' });
        return tabIds.map(tabId => {
            const [contentsId] = this.findTabTargets(tabId);
            const contents = contentsId === undefined ? null : webContents.fromId(contentsId);
            return { tabId, title: this.ownsWebview(contents) ? contents.getTitle() : '' };
        });
    }
    /**
     * 关闭指定标签页，成功后撤销目标登记。
     * @param tabId 浏览器外壳分配的标签页标识。
     */
    async closeTab(tabId) {
        // type 指定关闭标签；tabId 明确目标，省略时由外壳使用活动标签。
        const result = await this.requestTabCommand({ type: 'close', tabId });
        if (result) this.registerWebviewTarget(tabId, null);
        log.info(`[InnerBrowser] 关闭标签页结果: ${result}`);
        return result;
    }
    /**
     * 新建标签页并导航到指定地址
     * @param url 当前入口处理的地址或已解析的 URL；不修改调用方原值。
     */
    async createAndNavigateTab(url) {
        log.info(`[InnerBrowser] 开始创建标签页, URL: ${url}`);
        // type 指定新建标签；url 是新标签要导航的地址。
        const result = await this.requestTabCommand({ type: 'create', url });
        log.info(`[InnerBrowser] 新建标签页并导航结果: ${result}`);
        return result;
    }
    /** 通过一次性 MessageChannelMain 执行 tab 命令并关联返回值。
     * @param command 发往 browser.html 的标签操作命令及其参数。
     */
    requestTabCommand(command) {
        if (!this.view || this.view.webContents.isDestroyed()) {
            return Promise.reject(new Error('WebContentsView 不可用'));
        }
        // port1 等待结果，port2 随命令转移给 browser.html。
        const { port1, port2 } = new MessageChannelMain();
        // 内部 get-active 查询不续期；标签操作从发送到响应结束全程受保护。
        const finish = command.type === 'get-active' ? null : this.beginActivity();
        return new Promise((resolve, reject) => {
            /** renderer 未响应而端口关闭时拒绝请求，避免上层命令永久等待。
             * 无入参。
             */
            const onClose = () => reject(new Error('浏览器标签命令通道已关闭'));
            port1.once('close', onClose);
            port1.once('message', ({ data }) => {
                // 已收到响应后先移除异常关闭处理，主动 close 不应把正常响应判为失败。
                port1.removeListener('close', onClose);
                port1.close();
                if (data?.ok) {
                    // renderer 回包后立即关闭 port1；每个命令只允许一次响应。
                    resolve(data.value);
                    return;
                }
                reject(new Error(data?.error || '浏览器标签命令执行失败'));
            });
            port1.start();
            try {
                // port2 的所有权随 postMessage 转移到 browser.html renderer。
                this.view.webContents.postMessage(INNER_BROWSER_TAB_COMMAND_CHANNEL, command, [port2]);
            }
            catch (error) {
                // 消息未成功转交时立即清理本端并拒绝，不能继续等待不会到达的响应。
                port1.removeListener('close', onClose);
                port1.close();
                reject(error);
            }
        }).finally(() => finish?.());
    }
    /**
     * 切换到指定标签页
     * @param tabId 浏览器外壳分配的标签页标识。
     */
    async switchToTab(tabId) {
        log.info(`[InnerBrowser] 开始切换到标签页: ${tabId}`);
        // type 指定激活标签；tabId 是要切换到的外壳标签标识。
        const result = await this.requestTabCommand({ type: 'activate', tabId });
        log.info(`[InnerBrowser] 切换标签页结果: ${result}, 类型: ${typeof result}`);
        return result;
    }
}
