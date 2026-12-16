import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    INNER_BROWSER_OPERATION_TIMEOUT_MS,
    INNER_BROWSER_TOOLS,
} from "@openwork/types/inner-browser-tools";

class AutomationError extends Error {
    /** 保留工具错误码，调用边界据此生成稳定的失败结果。
     * @param code 供调用方识别的稳定错误码。
     * @param message 面向调用方的结果或错误说明。
     */
    constructor(code, message) {
        super(message);
        // 工具失败的稳定错误码，由 execute 边界输出给调用方。
        this.code = code;
    }
}

/** 抛出带浏览器错误前缀的异常，由 execute 统一转为失败结果。
 * @param code 供调用方识别的稳定错误码。
 * @param message 面向调用方的结果或错误说明。
 */
function throwAutomationError(code, message) {
    throw new AutomationError(`inner_browser_${code}`, message);
}

/** 读取 CDP 脚本结果；页面脚本异常不能被当作空值成功返回。
 * @param response CDP 命令返回的脚本求值结果。
 */
function readEvaluationResult(response) {
    if (response.exceptionDetails) {
        throwAutomationError("javascript_error", response.exceptionDetails.exception?.description
            || response.exceptionDetails.text || "JavaScript execution failed.");
    }
    const result = response.result;
    if (!result) throwAutomationError("javascript_error", "JavaScript returned no result.");
    // value 保留可序列化值或特殊数值文本；valueType 保留 CDP 返回的 JavaScript 类型。
    return { value: result.value ?? result.unserializableValue ?? null, valueType: result.type };
}

// Native control reuses the debugger attachment owned by WindowManager's file
// chooser interceptor. Each operation owns only its cancellation listeners.
/** 复用 WindowManager 已持有的 debugger，每次操作独立管理取消监听和快照。
 * 参数对象：resolveWindowManager 定位来源会话实例；resolveActivePage 定位当前网页；screenshotDirectory 为截图目录；timeoutMs 为操作超时毫秒数；captureScreenshot 在固定网页上执行截图。
 */
export function createInnerBrowserAutomation({
    captureExecutionGuard = () => () => {},
    // 页签操作仅按可信来源会话定位实例，不依赖活动网页就绪。
    resolveWindowManager,
    // 仅按可信来源会话定位网页，避免自动化操作落到其他会话。
    resolveActivePage,
    // 截图文件的输出目录；未注入时使用系统临时目录。
    screenshotDirectory = tmpdir(),
    // 单次工具请求的总超时预算，包含定位网页和执行动作，单位毫秒。
    timeoutMs = INNER_BROWSER_OPERATION_TIMEOUT_MS,
    // 默认截图保持网页隐藏且临时唤醒绘制；宿主可注入带有效性检查的实现。
    // stayHidden 防止截图激活窗口；stayAwake 允许隐藏页面完成绘制。
    captureScreenshot = (_manager, contents, _assertActive) => contents.capturePage(undefined, { stayHidden: true, stayAwake: true }),
}) {
    // 会话管理器 -> 最近一次可操作快照；弱引用不延长已关闭会话的生命周期。
    const snapshots = new WeakMap();
    // 当前执行器的节点 uid 序号，跨快照递增，避免新旧快照节点标识复用。
    let nextUid = 1;

    /** 在固定 guest 上执行操作，超时、销毁或 debugger 分离均取消且不重试。
     * @param manager 管理当前网页、布局及控制权的会话对象。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     * @param remainingMs 本次操作剩余的超时预算，单位毫秒。
     * @param action 取得控制权后执行的动作，接收当前操作提供的上下文。
     */
    async function withActiveTarget(manager, contents, remainingMs, action, assertCurrent) {
        assertCurrent();
        const debuggerClient = contents.debugger;
        if (!debuggerClient.isAttached()) debuggerClient.attach("1.3");
        let stopped = false;
        let rejectInterrupted;
        const interrupted = new Promise((_, reject) => { rejectInterrupted = reject; });
        /** 作废本次快照并中断操作，不分离其他调用共用的 debugger。
         * @param code 供调用方识别的稳定错误码。
         * @param message 面向调用方的结果或错误说明。
         */
        const interrupt = (code, message) => {
            if (stopped) return;
            stopped = true;
            snapshots.delete(manager);
            rejectInterrupted(new AutomationError(`inner_browser_${code}`, message));
        };
        /** 每次发送命令前后确认操作未结束且 guest 归属未变。
         * 无入参。
         */
        const assertActive = () => {
            assertCurrent();
            if (stopped) throwAutomationError("operation_cancelled", "Browser operation has ended; take a new snapshot before continuing.");
            if (!manager.ownsWebview(contents)) throwAutomationError("target_not_found", "Browser target closed during the operation.");
        };
        /** debugger 分离时取消当前操作。
         * 无入参。
         */
        const onDetach = () => interrupt("debugger_detached", "Browser debugger detached during the operation.");
        /** guest 销毁时取消当前操作。
         * 无入参。
         */
        const onDestroyed = () => interrupt("target_not_found", "Browser target closed during the operation.");
        debuggerClient.on("detach", onDetach);
        contents.on("destroyed", onDestroyed);
        // 超时只中断本次操作，不分离其他连接共用的 debugger，也不自动重试点击或输入。
        const timer = setTimeout(() => interrupt("operation_timeout", "Browser operation timed out; it was not retried."), remainingMs);
        /** 跟踪单次 CDP 命令的控制令牌，并在失败时同样释放。
         * @param method 要执行或检查的 CDP 方法名。
         * @param params 该 CDP 方法的协议参数。
         */
        const send = async (method, params = {}) => {
            assertActive();
            const finish = manager.beginAutomationCommand(method);
            try {
                const result = await debuggerClient.sendCommand(method, params);
                assertActive();
                return result;
            } finally { finish(); }
        };
        try {
            return await Promise.race([action(send, assertActive), interrupted]);
        } finally {
            stopped = true;
            clearTimeout(timer);
            debuggerClient.removeListener("detach", onDetach);
            contents.removeListener("destroyed", onDestroyed);
        }
    }

    /** 读取当前文档的后端节点标识，用于检测操作期间的页面导航。
     * @param send 在本次固定目标与超时预算内发送 CDP 命令的函数。
     */
    async function getDocumentBackendNodeId(send) {
        // depth=0 只取文档根节点，不为文档身份检查展开子树。
        const result = await send("DOM.getDocument", { depth: 0 });
        if (!result.root?.backendNodeId) throwAutomationError("snapshot_failed", "Could not identify the current document.");
        return result.root.backendNodeId;
    }

    /** 读取无障碍树及隐藏文本，只缓存当前文档可操作节点的 uid 映射。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     * @param manager 管理当前网页、布局及控制权的会话对象。
     * @param send 在本次固定目标与超时预算内发送 CDP 命令的函数。
     */
    async function captureAccessibilitySnapshot(contents, manager, send) {
        snapshots.delete(manager);
        const document = await getDocumentBackendNodeId(send);
        const response = await send("Accessibility.getFullAXTree");
        const nodes = new Map((response.nodes ?? []).map((node) => [node.nodeId, node]));
        const byUid = new Map();
        const lines = [];
        const visited = new Set();
        /** 按树顺序输出可见节点，忽略节点不增加缩进且循环引用只访问一次。
         * @param node 当前遍历的可访问性树节点。
         * @param depth 节点相对于根节点的层级，用于生成快照缩进。
         */
        function appendAccessibleNode(node, depth) {
            if (!node || visited.has(node.nodeId)) return;
            visited.add(node.nodeId);
            if (!node.ignored) {
                const uid = node.backendDOMNodeId ? nextUid++ : null;
                if (uid) byUid.set(uid, node.backendDOMNodeId);
                const name = node.name?.value;
                const value = node.value?.value;
                lines.push(`${"  ".repeat(depth)}${uid ? `[${uid}] ` : ""}${node.role?.value ?? "node"}`
                    + (name ? ` ${JSON.stringify(name)}` : "")
                    + (value !== undefined ? ` value=${JSON.stringify(value)}` : ""));
            }
            for (const childId of node.childIds ?? []) appendAccessibleNode(nodes.get(childId), depth + (node.ignored ? 0 : 1));
        }
        appendAccessibleNode(response.nodes?.[0], 0);
        // 下方脚本的 hidden(element) 检查元素及其祖先，补充可访问性树中遗漏的隐藏文本。
        const extra = readEvaluationResult(await send("Runtime.evaluate", {
            // 直接返回文本值，不保留需要另行释放的远程对象句柄。
            returnByValue: true,
            // 收集隐藏文本和控件标签，仅作快照补充，不为它们生成可操作 uid。
            expression: `(() => {
                if (!document.body) return '';
                const items = [];
                const hidden = element => {
                    if (getComputedStyle(element).visibility !== 'visible') return true;
                    for (let current = element; current; current = current.parentElement) {
                        const style = getComputedStyle(current);
                        if (style.display === 'none' || style.contentVisibility === 'hidden') return true;
                    }
                    return false;
                };
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                for (let node; (node = walker.nextNode());) {
                    const parent = node.parentElement;
                    if (!parent || parent.closest('script,style,noscript,template') || !hidden(parent)) continue;
                    const text = node.textContent.trim();
                    if (text) items.push(text);
                }
                const selector = 'a,button,input:not([type=hidden]),textarea,select,[role],[aria-label]';
                for (const element of document.querySelectorAll(selector)) {
                    if (!hidden(element) || element.closest('script,style,noscript,template')) continue;
                    const label = element.getAttribute('aria-label')
                        || element.getAttribute('placeholder') || element.getAttribute('title');
                    if (label) items.push(element.tagName.toLowerCase() + ' ' + JSON.stringify(label));
                }
                return [...new Set(items)].join('\\n');
            })()`,
        }));
        if (extra.value) {
            lines.push("DOM 中隐藏的内容（仅供读取，无可操作 uid）：", extra.value);
        }
        if (document !== await getDocumentBackendNodeId(send)) throwAutomationError("snapshot_stale", "The document changed while reading it. Take a new snapshot.");
        snapshots.set(manager, manager.captureSnapshotContext(contents, byUid, document));
        // snapshot 为供工具调用方读取的文本快照，节点 uid 与本次缓存对应。
        if (lines.length) return { snapshot: lines.join("\n") };
        const result = readEvaluationResult(await send("Runtime.evaluate", {
            // expression 限制正文回退文本长度；returnByValue 让结果直接作为字符串返回。
            expression: "document.body?.innerText?.substring(0, 3000) ?? ''", returnByValue: true,
        }));
        // snapshot 在无可访问性节点时使用正文，正文也为空则返回空页标记。
        return { snapshot: result.value || "(empty page)" };
    }

    /** 消费一次快照，确认页面和布局未变后解析 uid 对应的远程节点。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     * @param manager 管理当前网页、布局及控制权的会话对象。
     * @param uid 最近一次快照分配的节点标识，只能消费一次。
     * @param send 在本次固定目标与超时预算内发送 CDP 命令的函数。
     */
    async function resolveSnapshotNode(contents, manager, uid, send) {
        const cached = snapshots.get(manager);
        // Consume before dispatch: failed/partial mutations must not reuse UIDs.
        snapshots.delete(manager);
        if (!cached) throwAutomationError("snapshot_required", "Call browser_snapshot on this target before clicking or filling.");
        if (!manager.matchesSnapshotLayout(cached, contents) || cached.document !== await getDocumentBackendNodeId(send)) {
            throwAutomationError("snapshot_stale", "The active page, document or layout changed. Call browser_snapshot again.");
        }
        const backendNodeId = cached.byUid.get(uid);
        if (!backendNodeId) throwAutomationError("uid_not_found", "UID is not in this target's latest snapshot. Call browser_snapshot again.");
        // backendNodeId 是快照 uid 对应的后端 DOM 节点，不能由调用方任意指定。
        const resolved = await send("DOM.resolveNode", { backendNodeId });
        if (!resolved.object?.objectId) throwAutomationError("snapshot_stale", "Snapshot node no longer exists. Call browser_snapshot again.");
        // backendNodeId 用于几何查询；objectId 用于在同一节点上执行脚本和释放句柄。
        return { backendNodeId, objectId: resolved.object.objectId };
    }

    /** 按移动、按下、抬起的顺序发送一次真实鼠标点击。
     * @param send 在本次固定目标与超时预算内发送 CDP 命令的函数。
     * @param x 网页视口内的横坐标，单位为 CSS 像素。
     * @param y 网页视口内的纵坐标，单位为 CSS 像素。
     */
    async function dispatchClick(send, x, y) {
        // type 先移动指针；x、y 均为网页视口内的 CSS 像素坐标。
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await send("Input.dispatchMouseEvent", {
            // type 表示按下；x、y 沿用目标坐标；button 和 clickCount 表示单次左键点击。
            type: "mousePressed", x, y, button: "left", clickCount: 1,
        });
        await send("Input.dispatchMouseEvent", {
            // type 表示抬起；坐标、按键及次数与按下事件一致，完成本次点击。
            type: "mouseReleased", x, y, button: "left", clickCount: 1,
        });
    }

    /** 分发已校验的工具动作，页面和控制权均由外层固定。
     * @param tool 已经通过工具协议校验的浏览器工具名。
     * @param args 该工具经过校验的动作参数。
     * @param manager 管理当前网页、布局及控制权的会话对象。
     * @param contents 本次操作固定的网页 webContents，不在执行中切换目标。
     * @param send 在本次固定目标与超时预算内发送 CDP 命令的函数。
     * @param assertActive 检查固定网页及布局仍有效的回调，失效时抛出异常。
     */
    async function executeToolAction(tool, args, manager, contents, send, assertActive) {
        if (tool === "browser_snapshot") return captureAccessibilitySnapshot(contents, manager, send);
        if (tool === "browser_click" && args.uid === undefined) {
            snapshots.delete(manager);
            await dispatchClick(send, args.x, args.y);
            // action 标识已完成的工具；x、y 回传本次实际使用的点击坐标。
            return { action: tool, x: args.x, y: args.y };
        }
        if (tool === "browser_click" || tool === "browser_fill") {
            const node = await resolveSnapshotNode(contents, manager, args.uid, send);
            /** 在已解析节点上执行脚本，并统一读取脚本结果或抛出异常。
             * @param functionDeclaration 要在已解析远程节点上执行的函数源码。
             * @param callArguments 传给远程函数的 CDP 参数列表。
             */
            const callNode = async (functionDeclaration, callArguments = []) => readEvaluationResult(await send("Runtime.callFunctionOn", {
                // objectId 固定脚本接收者；functionDeclaration 为函数源码；arguments 为实参；returnByValue 直接返回执行值。
                objectId: node.objectId, functionDeclaration, arguments: callArguments, returnByValue: true,
            }));
            try {
                if (tool === "browser_click") {
                    await callNode("function() { this.scrollIntoView({block:'center', inline:'center', behavior:'instant'}); }");
                    // backendNodeId 与刚解析的快照节点一致，用它查询点击区域。
                    const { model } = await send("DOM.getBoxModel", { backendNodeId: node.backendNodeId });
                    const quad = model?.content;
                    if (!Array.isArray(quad) || quad.length !== 8 || !quad.every(Number.isFinite)) {
                        throwAutomationError("element_not_clickable", "Element has no clickable box.");
                    }
                    const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
                    const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
                    await dispatchClick(send, x, y);
                } else {
                    // Set the resolved DOM field directly: Input.insertText can
                    // silently do nothing in an unfocused embedded WebView.
                    // 实参的 value 字段按值传入目标文本，不将其拼接到函数源码中。
                    const filled = await callNode(`function(expectedValue) {
                        if (this.disabled || this.readOnly) throw new Error('Element is not editable');
                        if (this instanceof HTMLInputElement && !['text','search','url','tel','email','password','number'].includes(this.type)) {
                            throw new Error('Element is not a text input');
                        }
                        this.scrollIntoView({block:'center', behavior:'instant'});
                        this.focus();
                        if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) {
                            const prototype = this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                            Object.getOwnPropertyDescriptor(prototype, 'value').set.call(this, expectedValue);
                        } else if (this.isContentEditable) {
                            this.textContent = expectedValue;
                        } else throw new Error('Element is not a text input or contenteditable');
                        this.dispatchEvent(new InputEvent('input', {bubbles:true, composed:true, inputType:'insertText', data:expectedValue}));
                        this.dispatchEvent(new Event('change', {bubbles:true}));
                        return this.isConnected && (this.isContentEditable
                            ? this.textContent === expectedValue : this.value === expectedValue);
                    }`, [{ value: args.value }]);
                    if (filled.value !== true) throwAutomationError("fill_failed", "The field did not retain the requested text. Take a new snapshot before continuing.");
                }
            } finally {
                // Navigation can destroy the JS object; release is cleanup, not a retry.
                // objectId 是本次解析取得的远程句柄，导航后可能已被页面销毁。
                try { await send("Runtime.releaseObject", { objectId: node.objectId }); } catch { /* context may already be gone */ }
            }
            // action 标识已完成的工具；uid 是本次已消费的快照节点标识。
            return { action: tool, uid: args.uid };
        }
        if (tool === "browser_scroll") {
            snapshots.delete(manager);
            await send("Input.dispatchMouseEvent", {
                // 使用滚轮事件，不直接修改页面滚动位置。
                type: "mouseWheel",
                // 滚轮作用点相对于网页视口的横坐标，单位为 CSS 像素。
                x: args.x,
                // 滚轮作用点相对于网页视口的纵坐标，单位为 CSS 像素。
                y: args.y,
                // 水平滚动增量，单位为 CSS 像素。
                deltaX: args.deltaX,
                // 垂直滚动增量，单位为 CSS 像素。
                deltaY: args.deltaY,
            });
            // action 标识已完成的滚动工具；滚动后旧快照已失效。
            return { action: tool };
        }
        if (tool === "browser_eval") {
            snapshots.delete(manager);
            return readEvaluationResult(await send("Runtime.evaluate", {
                // expression 为待求值脚本；returnByValue 返回值内容；awaitPromise 等待异步结果。
                expression: args.expression, returnByValue: true, awaitPromise: true,
            }));
        }
        if (tool === "browser_screenshot") {
            const result = await captureScreenshot(manager, contents, assertActive);
            if (result.isEmpty()) throwAutomationError("screenshot_failed", "Browser did not return a screenshot.");
            const screenshotPath = join(screenshotDirectory, `mobilework-lingxi-${randomUUID()}.png`);
            assertActive();
            // flag=wx 排他创建文件，已有同名文件时失败，避免覆盖其他截图。
            await writeFile(screenshotPath, result.toPNG(), { flag: "wx" });
            // screenshot_path 是已写入的 PNG 绝对路径，供上层读取图片。
            return { screenshot_path: screenshotPath };
        }
        throwAutomationError("unsupported_tool", "Unsupported browser tool.");
    }

    return {
        /** 校验工具参数并执行会话页签或固定网页操作，返回统一结果。
         * @param input 工具请求，包含工具名、动作参数和来源会话标识。
         */
        async execute(input) {
            try {
                const assertCurrent = captureExecutionGuard();
                assertCurrent();
                if (typeof input?.tool !== "string" || !Object.hasOwn(INNER_BROWSER_TOOLS, input.tool) ||
                    ['browser_open_url', 'browser_close', 'browser_sso_list_systems'].includes(input.tool)) {
                    throwAutomationError("unsupported_tool", "Unsupported browser tool.");
                }
                const tool = input.tool;
                const parsed = INNER_BROWSER_TOOLS[tool].schema.safeParse(input.args ?? {});
                if (!parsed.success) throwAutomationError("invalid_arguments", parsed.error.message);
                const args = parsed.data;
                if (tool === 'browser_list_tabs' || tool === 'browser_close_tab') {
                    const sessionId = typeof input.sourceSessionId === 'string' ? input.sourceSessionId.trim() : '';
                    if (!sessionId) throwAutomationError('session_required', '页签操作需要当前任务。');
                    const manager = resolveWindowManager(sessionId);
                    if (!manager) throwAutomationError('session_not_found', '当前任务尚未打开浏览器。');
                    if (tool === 'browser_list_tabs') return { ok: true, tabs: await manager.listTabs() };
                    if (!await manager.closeTab(args.tabId))
                        throwAutomationError('tab_close_failed', '标签页未关闭：页签不存在或只剩最后一个页签。');
                    return { ok: true, target_id: String(args.tabId) };
                }
                const deadline = Date.now() + timeoutMs;
                let timer;
                let target;
                try {
                    target = await Promise.race([resolveActivePage(input?.sourceSessionId), new Promise((_, reject) => {
                        timer = setTimeout(() => reject(new AutomationError("inner_browser_operation_timeout", "Active page resolution timed out; no action was dispatched.")), timeoutMs);
                    })]);
                } finally { clearTimeout(timer); }
                assertCurrent();
                if (!target.ok) return target;
                const { manager, contents, activeTabId } = target;
                // exclusive 仅对截图启用，防止并发操作在截图期间改变页面。
                const releaseControl = await manager.acquireAutomationControl({ exclusive: tool === 'browser_screenshot' });
                try {
                assertCurrent();
                const remainingMs = deadline - Date.now();
                if (remainingMs <= 0) throwAutomationError("operation_timeout", "Active page resolution timed out; no action was dispatched.");
                // Resolve once per invocation and pin the action to this page.
                // Never switch to another page midway through a click or fill.
                const result = await withActiveTarget(manager, contents, remainingMs,
                    (send, assertActive) => executeToolAction(tool, args, manager, contents, send, assertActive), assertCurrent);
                // ok 表示执行成功；target_id 是标签标识；url、title 取执行后的页面；result 补充工具专属字段。
                return { ok: true, target_id: String(activeTabId), url: contents.getURL(), title: contents.getTitle(), ...result };
                } finally { releaseControl(); }
            } catch (error) {
                // ok 标识失败；errorCode 保留已知浏览器错误码；error 提供异常说明。
                return { ok: false, errorCode: error instanceof AutomationError ||
                    (typeof error?.code === 'string' && error.code.startsWith('inner_browser_')) ? error.code : "inner_browser_operation_failed",
                    error: error instanceof Error ? error.message : String(error) };
            }
        },
    };
}
