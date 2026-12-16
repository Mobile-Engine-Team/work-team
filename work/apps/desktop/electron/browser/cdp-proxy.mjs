import { webContents } from 'electron';
import { existsSync, mkdirSync, statSync } from 'fs';
import { isAbsolute } from 'path';
import * as http from 'http';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
 import { isForbiddenCertificateCommand } from './certificate-trust.mjs';
import { DEFAULT_BROWSER_CONNECTION_POLICY, parseBrowserConnectionPolicy } from '@openwork/types/inner-browser-display';
import {
    DOWNLOAD_BEHAVIOR_EVENT,
    DOWNLOAD_EVENT,
    FILE_CHOOSER_TIMEOUT_MS,
    FILE_UPLOAD_REQUEST_EVENT,
    INNER_BROWSER_CDP_PORT,
} from './constants.mjs';

const log = console;

/** 将 webContents.debugger 转为本地 CDP HTTP/WS 接口，仅暴露已登记的 guest。 */
export class CDPProxy {
    // 仅监听本机的 CDP HTTP 服务，处理目标发现与 WebSocket 升级请求。
    server;
    // 复用 HTTP upgrade 的 CDP WebSocket 服务，不独立占用监听端口。
    wss;
    // HTTP 与 WebSocket 共用的本地端口，未传入时采用浏览器固定端口。
    port;
    // 用于解析会话和 tab target 的进程级管理器。
    browserWindowManager;
    // 当前启动任务；null 表示没有启动在途，非空时合并并发启动请求。
    startPromise = null;
    // 当前停止任务；null 表示没有停止在途，重新监听前需等待旧端口释放。
    stopPromise = null;
    /** 创建 loopback HTTP 服务，并将 /devtools/page/:tabId 升级为 CDP WebSocket。
     * @param port HTTP 与 WebSocket 共用的本机监听端口。
     * @param browserWindowManager 提供会话定位和浏览器业务操作的管理器。
     */
    constructor(port = INNER_BROWSER_CDP_PORT, browserWindowManager) {
        this.browserWindowManager = browserWindowManager;
        this.port = port;
        this.server = http.createServer((req, res) => this.handleHttpRequest(req, res));
        this.server.on('error', (error) => {
            // listen 错误由 start() 统一分类；这里只记录监听成功后的运行时错误。
            if (!this.startPromise) {
                log.error(`[InnerBrowser] Proxy server failed on http://127.0.0.1:${this.port}:`, error);
            }
        });
        this.wss = new WebSocketServer({ noServer: true });
        this.server.on('upgrade', (request, socket, head) => {
            if (!this.isLocalCdpRequest(request)) {
                socket.end(
                    'HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'
                );
                return;
            }

            const url = new URL(request.url || '', `http://${request.headers.host}`);
            const pathname = url.pathname;
            // 匹配格式: /devtools/page/:tabId
            if (pathname.startsWith('/devtools/page/')) {
                let policy;
                try {
                    policy = parseBrowserConnectionPolicy(url.searchParams);
                }
                catch {
                    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
                    return;
                }
                const tabId = Number(pathname.split('/').pop() || '0');
                // 只有 WindowManager 已登记且 tabId 唯一的 guest 才允许升级连接。
                const target = Number.isSafeInteger(tabId) && tabId > 0
                    ? this.browserWindowManager.getTargetByTabId(tabId)
                    : null;
                const targetContents = target ? webContents.fromId(target.contentsId) : null;
                if (targetContents && target) {
                    // 先完成 HTTP upgrade，再把连接绑定到已验证的单个 guest debugger。
                    this.wss.handleUpgrade(request, socket, head, (ws) => {
                        this.handleWsConnection(ws, targetContents, target.windowManager, policy);
                    });
                }
                else {
                    // 非法或已失效 target 直接断开，不返回可探测的详细错误。
                    socket.destroy();
                }
            }
            else {
                socket.destroy();
            }
        });
    }
    /** 仅允许真实连接地址为 IPv4 本机回环地址的请求。 */
    isLocalCdpRequest(request) {
        return request.socket.remoteAddress === '127.0.0.1';
    }
    /** 写入 CDP 代理使用的 JSON 响应。
     * @param res 用于写入状态码、响应头与 JSON 正文的 HTTP 响应。
     * @param body 要返回或提交的业务数据，保留当前协议结构。
     * @param status HTTP 响应状态码，默认成功。
     */
    sendJson(res, body, status = 200) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    }
    /** 幂等启动本机 CDP 服务；端口释放后允许同一实例重试。
     * 无入参。
     */
    start() {
        const address = `http://127.0.0.1:${this.port}`;
        if (this.startPromise) {
            log.info('[InnerBrowser] CDP 代理正在启动，复用当前启动任务');
            return this.startPromise;
        }
        if (!this.stopPromise && this.server.listening) {
            log.info(`[InnerBrowser] CDP 代理已监听，复用 ${address}`);
            return Promise.resolve(address);
        }
        this.startPromise = (async () => {
            if (this.stopPromise) {
                log.info('[InnerBrowser] CDP 代理正在停止，等待端口释放后重新启动');
                await this.stopPromise;
            }
            if (this.server.listening) {
                log.info(`[InnerBrowser] CDP 代理停止请求结束后仍在监听，复用 ${address}`);
                return address;
            }
            /** 等待本次监听成功或失败，任一路径都移除另一侧的一次性监听。
             * 无入参。
             */
            const listen = () => new Promise((resolve, reject) => {
                /** 监听成功后解除本次启动错误回调。
                 * 无入参。
                 */
                const onListening = () => {
                    this.server.off('error', onError);
                    resolve();
                };
                /** 监听失败后解除成功回调，将原始错误交给启动流程。
                 * @param error 本次失败的原始异常或错误说明。
                 */
                const onError = (error) => {
                    this.server.off('listening', onListening);
                    reject(error);
                };
                this.server.once('listening', onListening);
                this.server.once('error', onError);
                this.server.listen(this.port, '127.0.0.1');
            });
            log.info(`[InnerBrowser] 开始监听 CDP 代理 ${address}`);
            try {
                await listen();
            }
            catch (error) {
                const code = typeof error === 'object' && error !== null
                    ? Reflect.get(error, 'code')
                    : null;
                if (code !== 'EADDRINUSE') {
                    log.error('[InnerBrowser] Failed to start CDP proxy:', error);
                    return null;
                }
                // 端口不代表进程所有权；另一应用或另一份客户端仍可能在使用它。
                log.warn(`[InnerBrowser] CDP 端口 ${this.port} 已被占用，保留现有进程，本实例暂不提供外部浏览器调试。`);
                return null;
            }
            log.info(`[InnerBrowser] Proxy server listening on ${address}`);
            return address;
        })().finally(() => {
            this.startPromise = null;
        });
        return this.startPromise;
    }
    /** 停止当前实例并释放 HTTP、WebSocket 和端口资源。
     * 无入参。
     */
    stop() {
        if (this.stopPromise) {
            log.info('[InnerBrowser] CDP 代理正在停止，复用当前停止任务');
            return this.stopPromise;
        }
        this.stopPromise = (async () => {
            if (this.startPromise) {
                log.info('[InnerBrowser] CDP 代理仍在启动，等待启动任务结束后停止');
                await this.startPromise;
            }
            log.info(`[InnerBrowser] 开始停止 CDP 代理，活动连接 ${this.wss.clients.size} 个`);
            for (const client of this.wss.clients) {
                client.terminate();
            }
            if (this.server.listening) {
                log.info(`[InnerBrowser] 关闭 CDP 代理端口 ${this.port}`);
                await new Promise((resolve, reject) => {
                    this.server.close((error) => error ? reject(error) : resolve());
                    this.server.closeAllConnections?.();
                });
            }
            log.info('[InnerBrowser] CDP 代理停止完成');
        })().catch((error) => {
            log.error('[InnerBrowser] Failed to stop CDP proxy:', error);
        }).finally(() => {
            this.stopPromise = null;
        });
        return this.stopPromise;
    }
    /** 路由 Chrome discovery 接口以及浏览器创建、关闭、接管和过程消息扩展接口。
     * @param req 当前 HTTP 请求，包含路径、请求头和正文流。
     * @param res 用于写入状态码、响应头与 JSON 正文的 HTTP 响应。
     */
    async handleHttpRequest(req, res) {
        if (!this.isLocalCdpRequest(req)) {
            res.writeHead(403, { Connection: 'close' });
            res.end();
            return;
        }

        // 自定义扩展接口沿用 discovery 风格：业务成功与失败均由 JSON body 表达。
        const url = req.url || '';
        // pathname 排除查询参数，供带会话 id 的扩展接口做稳定匹配。
        const pathname = new URL(url || '/', `http://127.0.0.1:${this.port}`).pathname;
        if (url === '/json/browser/create') {
            await this.browserCreate(res)
        }else if (url === '/json/browser/list'){
            await this.browserList(res)
        }else if (pathname === '/json/browser/close' || pathname.startsWith('/json/browser/close/')){
            await this.browserClose(pathname, res)
        }else if (pathname === '/json/browser/takeover' || pathname.startsWith('/json/browser/takeover/')){
            await this.browserTakeover(pathname, res)
        }else if (pathname === '/json/browser/message' || pathname.startsWith('/json/browser/message/')){
            await this.browserMessage(req, res)
        }else if (url === '/json' || url === '/json/list' || url.startsWith('/json/list/')) {
            await this.jsonList(url, res)
        }else if (url === '/json/version') {
            // discovery 客户端只依赖协议版本；此描述值不参与网页 User-Agent 设置。
            this.sendJson(res, {
                Browser: "Chrome/99.0.4844.84",
                "Protocol-Version": "1.3"
            });
        }else {
            res.writeHead(404);
            res.end();
        }
    }

    /** 返回指定会话可见的 CDP targets；未传会话时使用当前活动浏览器。
     * @param url 当前入口处理的地址或已解析的 URL；不修改调用方原值。
     * @param res 用于写入状态码、响应头与 JSON 正文的 HTTP 响应。
     */
    async jsonList(url, res){
        const listSessionPrefix = '/json/list/';
        let sessionId = null;
        if (url.startsWith('/json/list/')) {
            try {
                sessionId = decodeURIComponent(url.slice(listSessionPrefix.length));
            }
            catch {
                this.sendJson(res, { error: 'Invalid session id' });
                return;
            }
        }
        const allContents = webContents.getAllWebContents();
        // 未指定 sessionId 时由管理器返回最近活动的浏览器。
        let windowManager = this.browserWindowManager.getWindowManager(sessionId);
        if (sessionId && !windowManager) {
            this.sendJson(res, { error: 'Inner browser session not found' }, 404);
            return;
        }
        // 会话对象负责目标白名单和原生网页描述，代理只组装 CDP 地址与响应格式。
        const pages = windowManager ? windowManager.describeDebugPages(allContents) : [];
        const list = pages
            .map(page => {
                const tabId = page.tabId;
                return ({
                    description: "",
                    devtoolsFrontendUrl: `devtools://devtools/bundled/js_app.html?remoteFrontend=true&dockSide=undocked&ws=127.0.0.1:${this.port}/devtools/page/${tabId}`,
                    id: page.id,
                    tabId: tabId,
                    title: page.title,
                    type: page.type,
                    url: page.url,
                    webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/page/${tabId}`
                });
            });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        // 活动 tab 排在首位，未声明 target 的自动化客户端会优先连接当前页面。
        let activeTabId = await windowManager?.getActiveTabId();
        if (activeTabId) {
            let sort = list.sort((a, b) => {
                if (a.tabId == activeTabId)
                    return -1;
                if (b.tabId == activeTabId)
                    return 1;
                return 0;
            });
            res.end(JSON.stringify(sort));
            return;
        }
        res.end(JSON.stringify(list));
    }

    /** 生成一个会话的发现、关闭、接管和消息接口地址。
     * @param id 要描述的会话浏览器标识。
     */
    browserDescriptor(id) {
        const encodedId = encodeURIComponent(id);
        return {
            id,
            url: `/json/list/${encodedId}`,
            closeUrl: `/json/browser/close/${encodedId}`,
            takeoverUrl: `/json/browser/takeover/${encodedId}`,
            messageUrl: `/json/browser/message/${encodedId}`,
        };
    }

    /** 调用应用侧打开入口，返回新会话的控制接口。
     * @param res 用于写入状态码、响应头与 JSON 正文的 HTTP 响应。
     */
    async browserCreate(res){
        try {
            const result = await this.browserWindowManager.openBrowser();
            if (!result?.ok || typeof result.windowId !== 'string' || !result.windowId.trim()) {
                this.sendJson(res, { ok: false, error: result?.error || 'Failed to open inner browser' });
                return;
            }
            const id = result.windowId.trim();
            this.sendJson(res, { ok: true, ...this.browserDescriptor(id) });
        }
        catch (error) {
            this.sendJson(res, { error: error instanceof Error ? error.message : String(error) });
        }
    }

    /** 列出所有浏览器会话，并把当前活动会话排在首位。
     * @param res 用于写入状态码、响应头与 JSON 正文的 HTTP 响应。
     */
    async browserList(res){
        const list = this.browserWindowManager.getBrowserIds().map((id) => this.browserDescriptor(id));
        this.sendJson(res, list);
    }

    /** 解码会话 id 并释放对应浏览器资源。
     * @param url 当前入口处理的地址或已解析的 URL；不修改调用方原值。
     * @param res 用于写入状态码、响应头与 JSON 正文的 HTTP 响应。
     */
    async browserClose(url, res){
        const closePrefix = '/json/browser/close/';
        try {
            const id = decodeURIComponent(url.slice(closePrefix.length));
            const result = this.browserWindowManager.closeBrowser(id);
            this.sendJson(res, result);
        }
        catch {
            this.sendJson(res, { ok: false, error: 'Invalid browser id' });
        }
    }

    /** 通知 renderer 显示指定会话的人工接管入口。
     * @param url 当前入口处理的地址或已解析的 URL；不修改调用方原值。
     * @param res 用于写入状态码、响应头与 JSON 正文的 HTTP 响应。
     */
    async browserTakeover(url, res){
        const takeoverPrefix = '/json/browser/takeover/';
        try {
            const id = decodeURIComponent(url.slice(takeoverPrefix.length));
            const result = this.browserWindowManager.noticeManual(id);
            this.sendJson(res, result);
        }
        catch {
            this.sendJson(res, { ok: false, error: 'Invalid browser id' });
        }
    }

    // 向指定浏览器转发自动化过程消息。
    /** 读取扩展消息请求，并把过程消息投递到指定会话。
     * @param req 当前 HTTP 请求，包含路径、请求头和正文流。
     * @param res 用于写入状态码、响应头与 JSON 正文的 HTTP 响应。
     */
    async browserMessage(req, res){
        const messagePrefix = '/json/browser/message/';
        try {
            const requestUrl = new URL(req.url || '/', `http://127.0.0.1:${this.port}`);
            const id = decodeURIComponent(requestUrl.pathname.slice(messagePrefix.length));
            let message = '';
            if (req.method === 'GET') {
                // GET 供简单工具调用，消息从查询参数读取。
                message = requestUrl.searchParams.get('message') || '';
            }else if (req.method === 'POST') {
                // POST 支持 JSON 消息体；先完整收集流再解析，避免半包 JSON。
                const chunks = [];
                for await (const chunk of req) {
                    chunks.push(chunk);
                }
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                message = body?.message;
            }else {
                this.sendJson(res, { ok: false, error: 'Method not allowed' }, 405);
                return;
            }
            const result = this.browserWindowManager.sendMessage(id, message);
            this.sendJson(res, result);
        }
        catch (error) {
            this.sendJson(res, {
                ok: false,
                error: error instanceof Error ? error.message : 'Invalid request',
            });
        }
    }

    /** 在单个 WebSocket 与一个 guest debugger 之间双向转发 CDP 命令和事件。
     * @param ws 本次已建立的 WebSocket 连接。
     * @param targetContents 本次连接或操作固定的网页 guest。
     * @param windowManager 固定网页所属的会话管理对象。
     * @param policy 连接声明的人工接管与自动化交互策略。
     */
    handleWsConnection(ws, targetContents, windowManager, policy = DEFAULT_BROWSER_CONNECTION_POLICY) {
        // 本连接最初绑定的 guest id，仅用于定位与日志，不随活动标签切换而改变。
        const targetContentsId = targetContents.id;
        log.info(`[InnerBrowser] WS Client connected for webContents ${targetContentsId}`);
        // 客户端是否已启用 Target 发现，决定是否向它推送目标生命周期事件。
        let discoverTargets = false;
        // Browser.setDownloadBehavior 的路径只供下一次下载消费，避免污染后续任务。
        let nextDownloadPath = null;
        // 记录已通知客户端的 target，避免重复发送 created/destroyed。
        const trackedTargetIds = new Set();
        /** 同步提供本连接的下载策略，路径在下一次下载消费后清空。
         * @param behavior 客户端提交的下载方式及目标目录策略。
         */
        const provideDownloadBehavior = (behavior) => {
            // will-download 通过可变对象同步读取当前连接安装的策略。
            // 标记本次下载已被自动化接管，无须弹出普通下载目录选择器。
            behavior.allowed = true;
            // 下一次下载的一次性路径；null 时由下载管理器使用默认目录策略。
            behavior.downloadPath = nextDownloadPath;
            // 下载管理器确定保存路径后调用，避免后续下载复用本次显式路径。
            behavior.consumeDownloadPath = () => {
                nextDownloadPath = null;
            };
        };
        /** 仅向仍连接的客户端发送该 guest 的下载进度。
         * @param event 本次 Electron 事件，包含发送方或事件取消能力。
         * @param data 当前请求或事件携带的协议数据。
         */
        const sendDownloadEvent = (event, data) => {
            // 下载完成可能晚于 WebSocket 关闭，发送前必须检查连接状态。
            if (ws.readyState === ws.OPEN) {
                // 这里使用项目扩展的 {event, data} 包装，不伪装成标准 CDP method 事件。
                ws.send(JSON.stringify({ event, data }));
            }
        };
        /** 校验并安装当前 CDP 连接的下载策略。
         * @param data 当前请求或事件携带的协议数据。
         */
        const handleDownloadBehavior = (data) => {
            const behavior = data.params?.behavior;
            if (behavior !== 'allow' && behavior !== 'cancel') {
                ws.send(JSON.stringify({id: data.id,error: { code: -32602, message: 'behavior must be allow or cancel' }}));
                return;
            }
            if (behavior === 'allow' && targetContents.listeners(DOWNLOAD_BEHAVIOR_EVENT)
                .some(listener => listener !== provideDownloadBehavior)) {
                ws.send(JSON.stringify({id: data.id,error: {code: -32000,message: 'Another connection controls download behavior'}}));
                return;
            }
            let downloadPath = null;
            if (behavior === 'allow' && data.params?.downloadPath !== undefined) {
                downloadPath = typeof data.params.downloadPath === 'string'? data.params.downloadPath.trim(): '';
                if (!downloadPath || !isAbsolute(downloadPath)) {
                    ws.send(JSON.stringify({id: data.id,error: { code: -32602, message: 'downloadPath must be an absolute path' }}));
                    return;
                }
                try {
                    // 提前创建并验证目录，让错误在设置策略时返回，而不是下载中途失败。
                    mkdirSync(downloadPath, { recursive: true });
                    if (!statSync(downloadPath).isDirectory()) {
                        throw new Error('downloadPath is not a directory');
                    }
                }
                catch (error) {
                    ws.send(JSON.stringify({id: data.id,error: {code: -32000,message: error instanceof Error ? error.message : String(error)}}));
                    return;
                }
            }
            targetContents.removeListener(DOWNLOAD_BEHAVIOR_EVENT, provideDownloadBehavior);
            targetContents.removeListener(DOWNLOAD_EVENT, sendDownloadEvent);
            // 每次设置先撤销旧策略；这里的 cancel 只撤销自动化策略，后续下载回到 UI 流程。
            nextDownloadPath = null;
            if (behavior === 'allow') {
                nextDownloadPath = downloadPath;
                targetContents.on(DOWNLOAD_BEHAVIOR_EVENT, provideDownloadBehavior);
                targetContents.on(DOWNLOAD_EVENT, sendDownloadEvent);
            }
            ws.send(JSON.stringify({ id: data.id, result: {} }));
        };
        /** 通过脚本或 DOM 节点触发 file input，并在文件选择事件到达后写入本地文件。
         * @param data 当前请求或事件携带的协议数据。
         */
        const handleUploadFiles = async (data) => {
            const script = typeof data.params?.script === 'string' ? data.params.script.trim() : '';
            const selector = typeof data.params?.selector === 'string' ? data.params.selector.trim() : '';
            const backendNodeId = data.params?.backendNodeId;
            const hasBackendNodeId = Number.isSafeInteger(backendNodeId) && backendNodeId > 0;
            const files = Array.isArray(data.params?.files)
                ? data.params.files.map(path => typeof path === 'string' ? path.trim() : '')
                : [];
            if (files.length === 0 || (!script && !hasBackendNodeId && !selector)) {
                ws.send(JSON.stringify({id: data.id,error: {code: -32602,message: 'files and one of script, backendNodeId, or selector are required'}}));
                return;
            }
            if (!script && backendNodeId !== undefined && !hasBackendNodeId) {
                ws.send(JSON.stringify({id: data.id,error: {code: -32602,message: 'backendNodeId must be a positive safe integer'}}));
                return;
            }
            try {
                if (files.some(path => !path || !isAbsolute(path) || !existsSync(path) || !statSync(path).isFile())) {
                    throw new Error('files must contain existing absolute file paths');
                }
            }
            catch (error) {
                ws.send(JSON.stringify({id: data.id,error: {code: -32602,message: error instanceof Error ? error.message : String(error)}}));
                return;
            }
            // 单个 guest 同时只允许一个上传等待者，防止文件写入错误的 input。
            if (targetContents.listenerCount(FILE_UPLOAD_REQUEST_EVENT) > 0) {
                ws.send(JSON.stringify({id: data.id,error: {code: -32000,message: 'Another file upload is in progress'}}));
                return;
            }
            let fileChooserTimeoutId = null;
            // 这两个回调先占位，finally 可无条件执行统一清理。
            /** 上传取消回调先占位，Promise 建立后替换为 reject，供 finally 统一清理。
             * @param _error 取消事件附带的异常；当前取消流程不消费该值。
             */
            let cancelUpload = (_error) => { };
            /** 文件选择回调在创建等待 Promise 时安装，finally 统一移除。
             * 无入参。
             */
            let onFileChooser = () => { };
            /** guest 销毁后拒绝尚未完成的上传。
             * 无入参。
             */
            const onTargetDestroyed = () => cancelUpload(new Error('Upload target was destroyed'));
            /** 连接关闭后拒绝尚未完成的上传。
             * 无入参。
             */
            const onSocketClose = () => cancelUpload(new Error('CDP connection was closed'));
            // 先监听 fileChooserOpened，再执行触发操作，避免同步弹窗事件丢失。
            const uploadPromise = new Promise((resolve, reject) => {
                cancelUpload = reject;
                onFileChooser = (fileInputBackendNodeId) => {
                    if (fileChooserTimeoutId !== null) {
                        clearTimeout(fileChooserTimeoutId);
                        fileChooserTimeoutId = null;
                    }
                    // 延后一轮微任务，让 fileChooserOpened 当前监听栈先完成。
                    Promise.resolve().then(() => {
                        return targetContents.debugger.sendCommand('DOM.setFileInputFiles', {
                            files,
                            backendNodeId: fileInputBackendNodeId,
                        });
                    }).then(resolve, reject);
                };
                targetContents.once(FILE_UPLOAD_REQUEST_EVENT, onFileChooser);
                targetContents.once('destroyed', onTargetDestroyed);
                ws.once('close', onSocketClose);
                // 页面未触发 file input 时主动失败，避免 CDP 请求永久挂起。
                fileChooserTimeoutId = setTimeout(() => reject(new Error('File chooser was not opened in time')), FILE_CHOOSER_TIMEOUT_MS);
            });
            /** 将 CDP 脚本异常转为上传失败，保留原有异常消息优先级。
             * @param result CDP 脚本返回的结果，可能包含 exceptionDetails。
             * @param fallbackMessage 脚本未提供详细异常时使用的错误说明。
             */
            const throwOnException = (result, fallbackMessage) => {
                if (result.exceptionDetails) {
                    throw new Error(result.exceptionDetails.exception?.description ||
                        result.exceptionDetails.text || fallbackMessage);
                }
            };
            /** 按脚本、后端节点或选择器触发 file input，并释放远程节点对象。
             * 无入参。
             */
            const triggerFileChooser = async () => {
                if (script) {
                    const result = await targetContents.debugger.sendCommand('Runtime.evaluate', {
                        expression: script,
                        awaitPromise: true,
                        userGesture: true,
                    });
                    throwOnException(result, 'Upload script failed');
                    return;
                }
                let nodeReference;
                if (hasBackendNodeId) {
                    nodeReference = { backendNodeId };
                }
                else {
                    const { root } = await targetContents.debugger.sendCommand('DOM.getDocument', { depth: 0 });
                    if (!Number.isSafeInteger(root?.nodeId) || root.nodeId <= 0) {
                        throw new Error('Upload document could not be resolved');
                    }
                    const { nodeId } = await targetContents.debugger.sendCommand('DOM.querySelector', {
                        nodeId: root.nodeId,
                        selector,
                    });
                    if (!Number.isSafeInteger(nodeId) || nodeId <= 0) {
                        throw new Error(`Upload selector did not match an element: ${selector}`);
                    }
                    nodeReference = { nodeId };
                }
                const { object } = await targetContents.debugger.sendCommand('DOM.resolveNode', nodeReference);
                if (!object?.objectId) {
                    throw new Error('Upload trigger node could not be resolved');
                }
                try {
                    const result = await targetContents.debugger.sendCommand('Runtime.callFunctionOn', {
                        objectId: object.objectId,
                        functionDeclaration: `function() {
                            if (!this.isConnected || typeof this.click !== 'function') {
                                throw new Error('Upload trigger is not clickable');
                            }
                            this.click();
                        }`,
                        userGesture: true,
                    });
                    throwOnException(result, 'Upload trigger click failed');
                }
                finally {
                    try {
                        await targetContents.debugger.sendCommand('Runtime.releaseObject', { objectId: object.objectId });
                    }
                    catch (error) {
                        // 点击可能切换执行上下文；清理失败不能覆盖上传结果。
                        log.warn('[InnerBrowser] Failed to release upload trigger:', error);
                    }
                }
            };
            const triggerPromise = triggerFileChooser();
            try {
                // 触发操作和 input 写入必须同时成功，才向客户端报告上传完成。
                await Promise.all([triggerPromise, uploadPromise]);
                if (ws.readyState === ws.OPEN) {
                    ws.send(JSON.stringify({id: data.id,result: {uploaded: files.length}}));
                }
            }
            catch (error) {
                if (ws.readyState === ws.OPEN) {
                    ws.send(JSON.stringify({id: data.id,error: {code: -32000,message: error instanceof Error ? error.message : String(error)}}));
                }
            }
            finally {
                // Promise 已结束时 reject 不再改变结果，只用于唤醒仍等待的另一条异步链。
                cancelUpload(new Error('File upload finished'));
                if (!targetContents.isDestroyed()) {
                    targetContents.removeListener(FILE_UPLOAD_REQUEST_EVENT, onFileChooser);
                    targetContents.removeListener('destroyed', onTargetDestroyed);
                }
                ws.removeListener('close', onSocketClose);
                if (fileChooserTimeoutId !== null) {
                    clearTimeout(fileChooserTimeoutId);
                }
            }
        };
        /** 在当前连接绑定的页面执行单点或直接导航。
         * @param data 当前请求或事件携带的协议数据。
         */
        const handleNavigateWithSso = async (data) => {
            /** 回复当前导航请求；连接关闭后不再发送，且始终沿用原请求 id。
             * @param body 需要返回的导航结果或协议错误。
             */
            const reply = (body) => {
                if (ws.readyState === ws.OPEN) {
                    ws.send(JSON.stringify({ id: data.id, ...body }));
                }
            };
            const input = z.object({
                url: z.string().trim().url().pipe(z.string().refine((value) => {
                    const url = new URL(value);
                    return (url.protocol === 'http:' || url.protocol === 'https:')
                        && !url.username && !url.password;
                })),
                directAccess: z.boolean().default(false),
            }).strict().safeParse(data.params);
            if (!input.success) {
                reply({ error: {
                    code: -32602,
                    message: 'url must be a valid HTTP or HTTPS address and directAccess must be a boolean',
                } });
                return;
            }
            const { url, directAccess } = input.data;
            /** 仅在当前连接固定的 guest 上导航，地址不进入响应或日志。
             * @param address 已经确定的实际导航地址，不向外部响应泄露单点登录凭据。
             */
            const navigate = async (address) => {
                if (ws.readyState !== ws.OPEN || targetContents.isDestroyed()) {
                    throw new Error('Navigation unavailable');
                }
                // 单点地址只进入当前 WS 绑定的 debugger，不进入响应或日志。
                const navigation = await targetContents.debugger.sendCommand('Page.navigate', { url: address });
                if (typeof navigation?.errorText === 'string' && navigation.errorText.trim()) {
                    throw new Error('Navigation failed');
                }
            };
            /** 直接访问原地址，并返回未使用单点登录的原因。
             * @param reasonCode 跳过单点登录、改用原地址导航的原因码。
             * @param message 面向调用方的结果或错误说明。
             */
            const navigateDirectly = async (reasonCode, message) => {
                await navigate(url);
                reply({ result: { success: true, sso: { used: false, reasonCode, message } } });
            };
            try {
                if (directAccess === true) {
                    await navigateDirectly('direct_access_requested', '已按要求直接访问地址。');
                    return;
                }
                const matched = await this.browserWindowManager.matchSsoUrl(url)
                    .catch(() => ({
                        ok: false,
                        errorCode: 'inner_browser_sso_systems_unavailable',
                        error: '无法获取单点登录系统列表。',
                    }));
                if (!matched.ok) {
                    await navigateDirectly(matched.errorCode, matched.error);
                    return;
                }
                let navigationStarted = false;
                const result = await this.browserWindowManager.navigateSsoByUrl(
                    { url },
                    async (address) => {
                        navigationStarted = true;
                        await navigate(address);
                    },
                );
                if (result.ok) {
                    reply({ result: { success: true, sso: { used: true } } });
                } else if (!navigationStarted) {
                    await navigateDirectly('inner_browser_sso_generate_failed',
                        '获取单点登录地址失败，已直接访问原地址。');
                } else {
                    reply({ error: { code: -32000, message: '单点地址导航失败。' } });
                }
            } catch {
                reply({ error: { code: -32000, message: '网页导航失败。' } });
            }
        };
        /** 在当前连接所属的浏览器创建单点或直接访问标签页。
         * @param data 当前请求或事件携带的协议数据。
         */
        const handleCreateTarget = async (data) => {
            /** 回复当前标签创建请求；连接关闭后不再发送，且始终沿用原请求 id。
             * @param body 需要返回的标签标识或协议错误。
             */
            const reply = (body) => {
                if (ws.readyState === ws.OPEN) {
                    ws.send(JSON.stringify({ id: data.id, ...body }));
                }
            };
            const input = z.object({
                url: z.string().trim().pipe(z.union([
                    z.literal('about:blank'),
                    z.string().url().pipe(z.string().refine((value) => {
                        const url = new URL(value);
                        return (url.protocol === 'http:' || url.protocol === 'https:')
                            && !url.username && !url.password;
                    })),
                ])).default('about:blank'),
                directAccess: z.boolean().default(false),
            }).safeParse(data.params ?? {});
            if (!input.success) {
                reply({ error: {
                    code: -32602,
                    message: 'url must be about:blank or a valid HTTP or HTTPS address and directAccess must be a boolean',
                } });
                return;
            }
            const { url, directAccess } = input.data;
            /** 经当前会话的标签命令创建 target，只返回标签标识。
             * @param address 已经确定的实际导航地址，不向外部响应泄露单点登录凭据。
             */
            const createTarget = async (address) => {
                if (ws.readyState !== ws.OPEN || targetSubscription.isClosed()) {
                    throw new Error('Target creation unavailable');
                }
                // 沿用标签页命令通道，避免 createAndNavigateTab 将单点地址写入日志。
                const tabId = await windowManager.requestTabCommand({ type: 'create', url: address });
                if (!Number.isSafeInteger(tabId) || tabId <= 0) {
                    throw new Error('Target creation failed');
                }
                log.info(`[InnerBrowser] 新标签页创建成功, Tab ID: ${tabId}`);
                return String(tabId);
            };
            /** 用原地址创建标签，并保留跳过单点登录的原因。
             * @param reasonCode 跳过单点登录、改用原地址导航的原因码。
             * @param message 面向调用方的结果或错误说明。
             */
            const createDirectly = async (reasonCode, message) => {
                const targetId = await createTarget(url);
                reply({ result: { status: true, targetId,
                    sso: { used: false, reasonCode, message } } });
            };
            try {
                if (directAccess === true) {
                    await createDirectly('direct_access_requested', '已按要求直接访问地址。');
                    return;
                }
                if (url === 'about:blank') {
                    await createDirectly('sso_not_applicable', '空白页无需单点登录。');
                    return;
                }
                const matched = await this.browserWindowManager.matchSsoUrl(url)
                    .catch(() => ({
                        ok: false,
                        errorCode: 'inner_browser_sso_systems_unavailable',
                        error: '无法获取单点登录系统列表。',
                    }));
                if (!matched.ok) {
                    await createDirectly(matched.errorCode, matched.error);
                    return;
                }
                let creationStarted = false;
                let targetId;
                const result = await this.browserWindowManager.navigateSsoByUrl(
                    { url },
                    async (address) => {
                        creationStarted = true;
                        targetId = await createTarget(address);
                    },
                );
                if (result.ok) {
                    reply({ result: { status: true, targetId, sso: { used: true } } });
                } else if (!creationStarted) {
                    await createDirectly('inner_browser_sso_generate_failed',
                        '获取单点登录地址失败，已直接访问原地址。');
                } else {
                    reply({ error: { code: -32000, message: '单点标签页创建失败。' } });
                }
            } catch {
                reply({ error: { code: -32000, message: '新建标签页失败。' } });
            }
        };
        /** 将 React 新建 tab 转为 CDP Target.targetCreated 事件。
         * @param tabId 浏览器外壳分配的标签页标识。
         * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
         */
        const sendTargetCreated = (tabId, contents) => {
            const targetId = String(tabId);
            if (!discoverTargets || trackedTargetIds.has(targetId) || contents.isDestroyed() || ws.readyState !== ws.OPEN) {
                return;
            }
            trackedTargetIds.add(targetId);
            // targetId 固定使用 React tabId，WebSocket 地址再由代理层解析到 guest id。
            ws.send(JSON.stringify({event: 'Target.targetCreated',data: {targetId,type: 'webview',webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/page/${targetId}`}}));
        };
        /** 只为本连接已经跟踪的 target 推送销毁事件。
         * @param tabId 浏览器外壳分配的标签页标识。
         */
        const sendTargetDestroyed = (tabId) => {
            // 只有曾向本连接报告过 created 的 target 才补发 destroyed。
            const targetId = String(tabId);
            if (discoverTargets && trackedTargetIds.delete(targetId) && ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({ event: 'Target.targetDestroyed', data: { targetId }}));
            }
        };
        /** 登记 discovery 已提供的存量 target，后续仅推送增量。
         * 无入参。
         */
        const trackCurrentTargets = () => {
            // 现存 target 已由 /json/list 提供；这里只标记已知，随后仅推送增量事件。
            for (const tabId of windowManager.listTargetTabIds()) {
                trackedTargetIds.add(String(tabId));
            }
        };
        const targetSubscription = windowManager.watchTargets(sendTargetCreated, sendTargetDestroyed);
        try {
            // 文件选择拦截通常已附加 debugger；缺失时补齐并保持到 guest 销毁。
            if (!targetContents.debugger.isAttached()) targetContents.debugger.attach();
        }
        catch (error) {
            targetSubscription.stop();
            ws.close(1011, error instanceof Error ? error.message : 'Failed to attach browser debugger');
            return;
        }
        /** debugger 分离后关闭本连接，命令不切换到其他 guest。
         * 无入参。
         */
        const onDetach = () => {
            // debugger 被外部或 Electron 分离后，此 WebSocket 已无法继续执行命令。
            log.info(`[InnerBrowser] Debugger detached for contents ${targetContentsId}`);
            ws.close();
        };
        targetContents.debugger.on('detach', onDetach);
        // 本 WebSocket 在展示状态机中的连接标识，用于独立登记与释放交互策略。
        const connectionId = randomUUID();
        // 连接策略是否已经释放，防止关闭、错误和初始化失败重复注销。
        let released = false;
        /** 幂等释放当前连接策略，避免关闭与初始化失败重复清理。
         * 无入参。
         */
        const release = () => {
            if (released) return;
            released = true;
            windowManager.releaseAutomationConnection(connectionId);
        };
        ws.once('close', release);
        ws.once('error', release);
        // 登记策略并等待输入 ACK 的握手任务，后续命令共用同一就绪结果。
        const ready = windowManager.registerAutomationConnection(connectionId, policy).then(async state => {
            if (released) {
                windowManager.releaseAutomationConnection(connectionId);
                return false;
            }
            await windowManager.waitForInteraction(state.revision);
            return !released;
        }).catch(error => {
            release();
            log.error('[InnerBrowser] Connection initialization failed:', error);
            ws.close(1011, 'Browser initialization failed');
            return false;
        });
        // 已接收但尚未处理完的消息数量，用于限制单连接积压，完成后递减。
        let pendingMessages = 0;
        ws.on('message', async (message) => {
            if (ws.readyState !== ws.OPEN) return;
            if (++pendingMessages > 128 || message.length > 64 * 1024 * 1024) {
                ws.close(1009, 'Too many pending browser commands');
                pendingMessages -= 1;
                return;
            }
            let data;
            let finishCommand;
            let finishActivity;
            try {
                data = JSON.parse(message.toString());
                if (!data || typeof data !== 'object' || typeof data.method !== 'string' || !data.method) return;
                if (isForbiddenCertificateCommand(data.method, data.params)) {
                    ws.send(JSON.stringify({ id: data.id, error: {
                        code: -32000, message: '证书校验由应用管理。',
                    } }));
                    return;
                }
                // 9333 的有效命令均算活动，包含只读及执行失败的命令；空连接不续期。
                // 先登记再等待握手和输入确认，避免等待期间被空闲扫描关闭。
                finishActivity = windowManager.beginActivity();
                if (!await ready || released || ws.readyState !== ws.OPEN) return;
                await windowManager.waitForInteraction();
                finishCommand = windowManager.beginAutomationCommand(data.method);
                if (data.method === 'Target.setDiscoverTargets') {
                    // discovery 开关只影响本连接，不改变全局 target 注册表。
                    discoverTargets = data.params?.discover === true;
                    if (discoverTargets) {
                        trackCurrentTargets();
                    }else {
                        trackedTargetIds.clear();
                    }
                    ws.send(JSON.stringify({ id: data.id, result: {} }));
                    return;
                }
                if (data.method === 'Browser.setDownloadBehavior' || data.method === 'Page.setDownloadBehavior') {
                    handleDownloadBehavior(data);
                    return;
                }
                if (data.method === 'Page.uploadFiles') {
                    await handleUploadFiles(data);
                    return;
                }
                if (data.method === 'Page.navigateWithSso') {
                    await handleNavigateWithSso(data);
                    return;
                }
                if (data.method === 'Page.setInterceptFileChooserDialog' || data.method === 'Page.disable') {
                    // 文件选择拦截由内置浏览器常驻管理，禁止客户端关闭。
                    ws.send(JSON.stringify({id: data.id,error: {code: -32000,message: `${data.method} is managed by the built-in browser`}}));
                    return;
                }
                if (data.method === "Target.createTarget") {
                    await handleCreateTarget(data);
                    return;
                }
                else if (data.method === "Target.closeTarget") {
                    let tabIdStr = data.params.targetId ?? "0";
                    let tabId = Number(tabIdStr);
                    // targetId 使用 React tabId；反查结果用于快速拒绝明显无效的 guest id。
                    const webContentsId = windowManager.findTabTargets(tabId)[0];
                    log.info(`[InnerBrowser] 关闭标签页结果:  ${data.params.targetId} 不存在`);
                    if (!tabId || webContentsId <= 0) {
                        ws.send(JSON.stringify({id: data.id,result: { success: false }}));
                        return;
                    }
                    let flag = await windowManager.closeTab(tabId);
                    log.info(`[InnerBrowser] 关闭标签页结果: ${flag}  ${data.params.targetId}`);
                    ws.send(JSON.stringify({id: data.id,result: { success: flag }}));
                    return;
                }
                else if (data.method === "Target.activateTarget") {
                    let tabIdStr = data.params.targetId ?? "0";
                    let tabId = Number(tabIdStr);
                    // 映射命中时得到当前会话的 guest id，最终是否可切换仍由 renderer 返回。
                    const webContentsId = windowManager.findTabTargets(tabId)[0];
                    log.info(`[InnerBrowser] 切换标签页: targetId=${webContentsId}, tabId=${tabId}`);
                    if (!tabId || webContentsId <= 0) {
                        ws.send(JSON.stringify({id: data.id,result: { success: false }}));
                        return;
                    }
                    let flag = await windowManager.switchToTab(tabId);
                    log.info(`[InnerBrowser] 切换标签页结果: ${flag}  targetId=${webContentsId}`);
                    ws.send(JSON.stringify({id: data.id,result: { success: flag }}));
                    return;
                }
                log.info(`[InnerBrowser] [ID:${targetContents.id}] Sent CMD: ${data.method}`);
                // 未被代理层接管的标准 CDP 指令直接转给当前 guest debugger。
                await targetContents.debugger.sendCommand(data.method, data.params)
                    .then(result => {
                    // 发送前检查 WebSocket 是否仍然打开
                    if (ws.readyState === ws.OPEN) {
                        ws.send(JSON.stringify({ id: data.id, result }));
                    }
                })
                    .catch(error => {
                    log.error(`[InnerBrowser] Command error:`, error);
                    // 发送前检查 WebSocket 是否仍然打开
                    if (ws.readyState === ws.OPEN) {
                        ws.send(JSON.stringify({ id: data.id, error }));
                    }
                });
            }
            catch (e) {
                if (ws.readyState === ws.OPEN) {
                    ws.send(JSON.stringify({ id: data?.id, error: { code: -32000, message: e.message } }));
                }
                log.error('[InnerBrowser] WS command failed:', e);
            }
            finally {
                finishCommand?.();
                // 底层命令真正结束后才释放保护，WS 提前断开不缩短保护时间。
                finishActivity?.();
                pendingMessages -= 1;
            }
        });
        ws.once('close', () => {
            // 连接结束后只移除本连接安装的监听器，debugger 保留给文件选择拦截复用。
            log.info(`[InnerBrowser] WS Client disconnected for contents ${targetContentsId}`);
            nextDownloadPath = null;
            targetSubscription.stop(true);
            if (!targetContents || targetContents.isDestroyed()) {
                return;
            }
            targetContents.removeListener(DOWNLOAD_BEHAVIOR_EVENT, provideDownloadBehavior);
            targetContents.removeListener(DOWNLOAD_EVENT, sendDownloadEvent);
            targetContents.debugger.removeListener('detach', onDetach);
            // debugger 保持附加状态，后续 CDP 客户端可直接复用且文件选择拦截不会失效。
        });
    }
}
