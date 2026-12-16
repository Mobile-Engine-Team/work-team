import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { z } from "zod";
import { createInnerBrowserAutomation } from "./automation.mjs";
import { DOWNLOAD_BEHAVIOR_EVENT, DOWNLOAD_EVENT, INNER_BROWSER_OPENED_CHANNEL, TARGET_CREATED_EVENT, TARGET_DESTROYED_EVENT } from "./constants.mjs";
import { InnerBrowserSso } from "./sso.mjs";
import { BrowserDisplayState, browserDisplayError } from './display-state.mjs';
import { DEFAULT_BROWSER_CONNECTION_POLICY, parseBrowserConnectionPolicy } from '@openwork/types/inner-browser-display';
import { randomUUID } from 'node:crypto';
import { isForbiddenCertificateCommand } from './certificate-trust.mjs';
import * as browserConstants from './constants.mjs';

const APP_SOURCE = await readFile(new URL("./app.mjs", import.meta.url), "utf8");
const AUTOMATION_SOURCE = await readFile(new URL("./automation.mjs", import.meta.url), "utf8");
const CDP_PROXY_SOURCE = await readFile(new URL("./cdp-proxy.mjs", import.meta.url), "utf8");
const MAIN_SOURCE = await readFile(new URL("../main.mjs", import.meta.url), "utf8");
const WINDOW_MANAGER_SOURCE = await readFile(new URL("./window-manager.mjs", import.meta.url), "utf8");
const CDP_LOGS = [];

/** 加载真实窗口方法供测试替身复用，避免为新边界手写另一套实现。
 * @param globals 原生网页查询等需要由用例控制的依赖。
 */
function windowManagerPrototype(globals = {}) {
    const classStart = WINDOW_MANAGER_SOURCE.indexOf('export class WindowManager');
    return runInNewContext(`(${WINDOW_MANAGER_SOURCE.slice(classStart + 'export '.length)})`, {
        ...browserConstants, BrowserDisplayState, browserDisplayError, performance,
        log: { info() {}, error() {} }, ...globals,
    }).prototype;
}

// Exercise production methods without importing Electron or creating native windows.
const resolutionStart = APP_SOURCE.indexOf("    async resolveActivePage(");
const resolutionEnd = APP_SOURCE.indexOf("    /**", resolutionStart);
assert.notEqual(resolutionStart, -1);
assert.notEqual(resolutionEnd, -1);
const connectionStart = CDP_PROXY_SOURCE.indexOf("    handleWsConnection(");
const connectionEnd = CDP_PROXY_SOURCE.lastIndexOf("\n}");
assert.notEqual(connectionStart, -1);
assert.notEqual(connectionEnd, -1);
const handleWsConnection = runInNewContext(`({ ${CDP_PROXY_SOURCE.slice(connectionStart, connectionEnd)} }).handleWsConnection`, {
    log: { info(...args) { CDP_LOGS.push(args); }, error() {} }, z, URL,
    DOWNLOAD_BEHAVIOR_EVENT, DOWNLOAD_EVENT, TARGET_CREATED_EVENT, TARGET_DESTROYED_EVENT,
    DEFAULT_BROWSER_CONNECTION_POLICY, randomUUID,
    isForbiddenCertificateCommand,
});

function fixture(options = {}) {
    const calls = [];
    function contents(id, hostId) {
        let attached = false;
        const value = Object.assign(new EventEmitter(), {
            id, hostWebContents: { id: hostId }, documentId: id * 10, destroyed: false,
            url: "https://example.com/", title: "Example", type: "webview",
        });
        const page = Object.assign(value, {
            getType: () => value.type, isDestroyed: () => value.destroyed,
            getTitle: () => value.title, getURL: () => value.url,
            async capturePage(_rect, opts) {
                assert.deepEqual(opts, { stayHidden: true, stayAwake: true });
                return { isEmpty: () => false, toPNG: () => Buffer.from("PNG fixture") };
            },
        });
        const debug = Object.assign(new EventEmitter(), {
            isAttached: () => attached,
            attach() { assert.equal(attached, false); attached = true; },
            detach() { attached = false; debug.emit("detach"); },
            async sendCommand(method, params) {
                calls.push({ id, method, params });
                if (options.command) {
                    const override = options.command(method, params, value);
                    if (override !== undefined) return override;
                }
                if (method === "DOM.getDocument") return { root: { backendNodeId: value.documentId } };
                if (method === "Accessibility.getFullAXTree") return { nodes: [
                    { nodeId: "root", backendDOMNodeId: value.documentId, role: { value: "RootWebArea" }, childIds: ["input"] },
                    { nodeId: "input", backendDOMNodeId: value.documentId + 1, role: { value: "textbox" }, name: { value: "姓名" } },
                ] };
                if (method === "DOM.resolveNode") return { object: { objectId: "node-" + id } };
                if (method === "DOM.getBoxModel") return { model: { content: [10, 20, 110, 20, 110, 60, 10, 60] } };
                if (method === "Runtime.callFunctionOn") return params.functionDeclaration.includes("expectedValue")
                    ? { result: { type: "boolean", value: true } } : { result: { type: "undefined" } };
                if (method === "Runtime.evaluate") return params.expression.includes('document.createTreeWalker')
                    ? { result: { type: 'string', value: options.hiddenContent ?? '' } }
                    : { result: { type: "object", value: { answer: 42 } } };
                return {};
            },
        });
        return Object.assign(page, { debugger: debug });
    }
    const allContents = new Map([[41, contents(41, 7)], [42, contents(42, 7)], [43, contents(43, 8)]]);
    function manager(hostId, entries) {
        const display = new BrowserDisplayState(String(hostId), state => display.ack(state.instanceId, state.revision));
        return Object.setPrototypeOf({
            display, layoutRevision: 0, idleSince: performance.now(), activeOperations: 0,
            view: { webContents: Object.assign(new EventEmitter(), { id: hostId }) },
            takeoverActive: false, activeTabId: entries[0][1],
            webviewContentsMap: new Map(entries),
            async getActiveTabId() { return this.activeTabId; },
            async waitForWebviewTarget(tabId = null) { return entries.some(([, id]) => tabId === null || id === tabId); },
        }, windowManagerPrototype({ webContents: { fromId: (id) => allContents.get(id) } }));
    }
    const managers = new Map([
        ["ses_a", manager(7, [[41, 101], [42, 102]])],
        ["ses_b", manager(8, [[43, 201]])],
    ]);
    const resolvedSessions = [];
    const resolveActivePage = runInNewContext(`({ ${APP_SOURCE.slice(resolutionStart, resolutionEnd)} }).resolveActivePage`, {
        webContents: { fromId: (id) => allContents.get(id) },
    });
    const automation = createInnerBrowserAutomation({
        resolveWindowManager: (sessionId) => managers.get(sessionId),
        resolveActivePage: (sourceSessionId) => {
            resolvedSessions.push(sourceSessionId);
            return resolveActivePage.call({ windowManagerMap: managers }, sourceSessionId);
        },
        ...options,
    });
    const execute = (tool, args = {}, sourceSessionId = "ses_a") => automation.execute({ tool, args, sourceSessionId });
    const snapshotUid = async () => {
        const result = await execute("browser_snapshot");
        assert.equal(result.ok, true, JSON.stringify(result));
        return Number(result.snapshot.match(/\[(\d+)\] textbox/)[1]);
    };
    return { automation, execute, snapshotUid, calls, managers, allContents, resolvedSessions };
}

test("exposes only local execution and resolves the trusted session through the app boundary", async () => {
    const f = fixture();
    assert.deepEqual(Object.keys(f.automation), ["execute"]);
    assert.equal((await f.execute("browser_snapshot")).ok, true);
    assert.deepEqual(f.resolvedSessions, ["ses_a"]);
});

test('内部工具仅调用窗口操作，快照与命令执行不读取窗口字段', async () => {
    const f = fixture();
    const manager = f.managers.get('ses_a');
    const operations = new Proxy(manager, {
        get(target, name) {
            const value = Reflect.get(target, name);
            assert.equal(typeof value, 'function', `工具不应读取窗口属性 ${String(name)}`);
            return value.bind(target);
        },
    });
    const automation = createInnerBrowserAutomation({
        resolveWindowManager() { assert.fail('页面操作不查询其他实例'); },
        resolveActivePage: async () => ({ ok: true, manager: operations, contents: f.allContents.get(41) }),
    });
    const snapshot = await automation.execute({ tool: 'browser_snapshot', args: {}, sourceSessionId: 'ses_a' });
    assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
    const uid = Number(snapshot.snapshot.match(/\[(\d+)\] textbox/)[1]);
    const clicked = await automation.execute({ tool: 'browser_click', args: { uid }, sourceSessionId: 'ses_a' });
    assert.equal(clicked.ok, true, JSON.stringify(clicked));
    assert.ok(f.calls.some(call => call.method === 'Input.dispatchMouseEvent'));
    assert.equal(manager.display.internalControls.size, 0);
    assert.equal(manager.display.commands.size, 0);
});

test('CDP 发现只使用会话描述，保留目标白名单、活动标签排序与调试地址', async () => {
    const start = CDP_PROXY_SOURCE.indexOf('    async jsonList(');
    const end = CDP_PROXY_SOURCE.indexOf('    /**', start);
    const contents = [41, 42, 43, 7].map(id => ({
        id, getURL: () => `https://example.test/${id}`,
        getType: () => id === 7 ? 'window' : 'webview', getTitle: () => `页面 ${id}`,
    }));
    const manager = Object.setPrototypeOf({
        webviewContentsMap: new Map([[41, 101], [42, 102]]),
        getActiveTabId: async () => 102,
    }, windowManagerPrototype());
    const operations = new Proxy(manager, {
        get(target, name) {
            const value = Reflect.get(target, name);
            assert.equal(typeof value, 'function', `CDP 不应读取窗口属性 ${String(name)}`);
            return value.bind(target);
        },
    });
    const jsonList = runInNewContext(`({ ${CDP_PROXY_SOURCE.slice(start, end)} }).jsonList`, {
        webContents: { getAllWebContents: () => contents }, log: { info() {} },
    });
    const requested = [];
    let status;
    let responseText = '';
    await jsonList.call({ port: 9333, browserWindowManager: { getWindowManager(id) {
        requested.push(id);
        return operations;
    } } }, '/json/list/ses_a', {
        writeHead(value) { status = value; }, end(value) { responseText = value; },
    });
    assert.deepEqual(requested, ['ses_a']);
    assert.equal(status, 200);
    const body = JSON.parse(responseText);
    assert.ok(Array.isArray(body));
    assert.deepEqual(body.map(page => page.id), [42, 41]);
    assert.deepEqual(body.map(page => page.tabId), [102, 101]);
    assert.equal(body[0].webSocketDebuggerUrl, 'ws://127.0.0.1:9333/devtools/page/102');
    assert.equal(body[0].url, 'https://example.test/42');
});

test("embedded browsing is visible without takeover and restores after temporary occlusion", () => {
    const start = WINDOW_MANAGER_SOURCE.indexOf("    syncTakeoverPresentation(");
    const end = WINDOW_MANAGER_SOURCE.indexOf("    async suspendTakeover(", start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    // 保留全部同名定义，确保测试也能发现后面的实现覆盖前面的回归。
    const manager = runInNewContext(`new (class { ${WINDOW_MANAGER_SOURCE.slice(start, end)} })()`);
    const visibility = [];
    const layouts = [];
    let guestDestroyed = false;
    let windowDestroyed = false;
    const view = {
        webContents: { isDestroyed: () => guestDestroyed },
        setVisible: (visible) => visibility.push(visible),
    };
    const mainWindow = {
        isDestroyed: () => windowDestroyed,
        contentView: { children: [view] },
    };
    const bounds = { x: 10, y: 20, width: 600, height: 400 };
    manager.view = view;
    manager.updateViewBounds = (value) => layouts.push(value);
    for (const takeoverActive of [false, true]) {
        manager.takeoverActive = takeoverActive;
        manager.syncTakeoverPresentation(mainWindow, true, bounds);
        manager.syncTakeoverPresentation(mainWindow, false, bounds);
        manager.syncTakeoverPresentation(mainWindow, true, bounds);
    }
    assert.deepEqual(visibility, [true, false, true, true, false, true]);
    assert.deepEqual(layouts, [bounds, bounds, bounds, bounds]);
    guestDestroyed = true;
    manager.syncTakeoverPresentation(mainWindow, true, bounds);
    guestDestroyed = false;
    windowDestroyed = true;
    manager.syncTakeoverPresentation(mainWindow, true, bounds);
    windowDestroyed = false;
    mainWindow.contentView.children = [];
    manager.syncTakeoverPresentation(mainWindow, true, bounds);
    manager.view = null;
    manager.syncTakeoverPresentation(mainWindow, true, bounds);
    assert.equal(visibility.length, 6);
    assert.equal(layouts.length, 4);
});

test("keeps local execution behind the authenticated bridge without a CDP target tool", () => {
    const authIndex = MAIN_SOURCE.indexOf("if (!authorizedUiControlRequest(request))");
    const routeIndex = MAIN_SOURCE.indexOf("url.pathname === INNER_BROWSER_TOOLS_PATH");
    assert.notEqual(authIndex, -1);
    assert.notEqual(routeIndex, -1);
    assert.ok(authIndex < routeIndex);
    assert.match(MAIN_SOURCE.slice(routeIndex, routeIndex + 500), /browserWindowManager\.automation\.execute\(input\)/);
    assert.match(APP_SOURCE, /resolveActivePage: \(sessionId\) => this\.resolveActivePage\(sessionId\)/);
    assert.doesNotMatch(MAIN_SOURCE, /\/inner-browser\/automation-target|getAutomationTarget/);
    assert.doesNotMatch(APP_SOURCE, /getAutomationTarget/);
    assert.doesNotMatch(APP_SOURCE, /runtimeInitialized|cdpStartPromise|EADDRINUSE|\.isListening\(/);
    assert.doesNotMatch(APP_SOURCE, /CDPProxy|INNER_BROWSER_CDP_PORT|cdpProxy/);
    assert.doesNotMatch(AUTOMATION_SOURCE, /INNER_BROWSER_CDP_PORT|webSocketDebuggerUrl|describeTarget|CDPProxy|WebSocket/);
    assert.match(AUTOMATION_SOURCE, /debuggerClient\.sendCommand\(method, params\)/);
    assert.doesNotMatch(WINDOW_MANAGER_SOURCE, /automationEpoch/);
    assert.doesNotMatch(AUTOMATION_SOURCE, /manual_takeover_active|INNER_BROWSER_TAKEOVER_EVENT/);
    assert.match(WINDOW_MANAGER_SOURCE, /waitForWebviewTarget\(tabId = null/);
    assert.match(CDP_PROXY_SOURCE, /import fkill from 'fkill'/);
    assert.match(CDP_PROXY_SOURCE, /this\.server\.listening/);
    assert.match(CDP_PROXY_SOURCE, /EADDRINUSE/);
    assert.doesNotMatch(CDP_PROXY_SOURCE, /process\.platform|spawnSync|taskkill|powershell|lsof|fuser/i);
});

test('绑定或重建主窗口不启动外部 CDP 端口，IPC 仍只注册一次', () => {
    const start = APP_SOURCE.indexOf('    innerCreateWindow(');
    const end = APP_SOURCE.indexOf('    /**', start);
    const bind = runInNewContext(`({ ${APP_SOURCE.slice(start, end)} }).innerCreateWindow`, {
        log: { info() {} },
    });
    let registered = 0;
    const tracked = [];
    const manager = {
        ipcInitialized: false,
        setIpc() { registered += 1; },
        startIdleTracking(window) { tracked.push(window); },
    };
    const first = { id: 1 };
    const second = { id: 2 };
    bind.call(manager, first);
    bind.call(manager, second);
    assert.equal(manager.mainWindow, second);
    assert.equal(registered, 1);
    assert.deepEqual(tracked, [first, second]);
});

test("only the current session's active page is selected, without exposing an endpoint or listing tabs", async () => {
    const f = fixture();
    f.managers.get("ses_a").activeTabId = 102;
    const result = await f.execute("browser_snapshot");
    assert.equal(result.target_id, "102");
    assert.ok(f.calls.every((call) => call.id === 42));
    assert.equal(result.tabs, undefined);
    assert.doesNotMatch(JSON.stringify(result), /9333|9222|webSocket|browser_url/);
    assert.equal((await f.execute("browser_snapshot", {}, "ses_b")).target_id, "201");
    assert.equal((await f.execute("browser_snapshot", {}, "ses_missing")).errorCode, "inner_browser_session_not_found");
    for (const tool of ["browser_list", "browser_navigate"]) {
        assert.equal((await f.execute(tool)).errorCode, "inner_browser_unsupported_tool");
    }
});

test("rejects missing session, cross-session targets, shell documents and unknown arguments", async () => {
    const f = fixture();
    assert.equal((await f.execute("browser_snapshot", {}, "")).errorCode, "inner_browser_session_required");
    for (const args of [{ target_id: "201" }, { target_id: "101" }, { browser_url: "http://127.0.0.1:9222" }, { sourceSessionId: "ses_b" }]) {
        assert.equal((await f.execute("browser_snapshot", args)).errorCode, "inner_browser_invalid_arguments");
    }
    for (const activeTabId of [null, 999, 201]) {
        f.managers.get("ses_a").activeTabId = activeTabId;
        assert.equal((await f.execute("browser_snapshot")).errorCode, "inner_browser_target_not_ready");
    }
    f.managers.get("ses_a").activeTabId = 101;
    f.allContents.get(41).type = "window";
    assert.equal((await f.execute("browser_snapshot")).errorCode, "inner_browser_target_not_ready");
    f.allContents.get(41).type = "webview";
    f.allContents.get(41).hostWebContents.id = 8;
    assert.equal((await f.execute("browser_snapshot")).errorCode, "inner_browser_target_not_ready");
    assert.equal((await f.execute("__proto__")).errorCode, "inner_browser_unsupported_tool");
    assert.equal(f.calls.length, 0);
});

test("导航工具不进入页面执行器，不解析网页或获取控制权", async () => {
    const automation = createInnerBrowserAutomation({
        resolveWindowManager() { assert.fail('浏览器生命周期操作不查询页签实例'); },
        resolveActivePage() { assert.fail("导航工具不能进入页面解析流程"); },
    });
    for (const tool of ["browser_open_url", "browser_close", "browser_sso_list_systems"]) {
        const result = await automation.execute({ sourceSessionId: "ses_a", tool, args: {} });
        assert.equal(result.errorCode, "inner_browser_unsupported_tool");
    }
});

test('关闭标签页只操作来源会话，保留最后一个标签且失败不撤销目标', async () => {
    const tabs = new Set([101, 102, 103]);
    const commands = [];
    const removed = [];
    const manager = {
        activeTabId: 102,
        closeTab: windowManagerPrototype().closeTab,
        async requestTabCommand(command) {
            commands.push(structuredClone(command));
            return tabs.size > 1 && tabs.delete(command.tabId);
        },
        registerWebviewTarget(tabId, contents) {
            assert.equal(contents, null);
            removed.push(tabId);
        },
    };
    const managers = new Map([
        ['task', manager], ['other', { ...manager, closeTab: () => assert.fail('不能关闭其他会话') }],
    ]);
    const automation = createInnerBrowserAutomation({
        resolveWindowManager: (sessionId) => managers.get(sessionId),
        resolveActivePage() { assert.fail('关闭标签页不依赖活动网页就绪'); },
    });
    const invoke = (sourceSessionId, tabId) => automation.execute({ sourceSessionId, tool: 'browser_close_tab', args: { tabId } });
    for (const session of [undefined, null, '', '   '])
        assert.equal((await invoke(session, 101)).errorCode, 'inner_browser_session_required');
    for (const tabId of [undefined, 0, -1, 1.5, '101', Number.MAX_SAFE_INTEGER + 1])
        assert.equal((await invoke('task', tabId)).errorCode, 'inner_browser_invalid_arguments');
    assert.equal((await invoke('missing', 101)).errorCode, 'inner_browser_session_not_found');
    assert.equal(commands.length, 0);
    for (const tabId of [201, 999])
        assert.equal((await invoke('task', tabId)).errorCode, 'inner_browser_tab_close_failed');
    assert.deepEqual(removed, []);
    for (const tabId of [101, 102]) {
        assert.deepEqual(await invoke(' task ', tabId), { ok: true, target_id: String(tabId) });
        assert.equal(tabs.has(tabId), false);
    }
    assert.deepEqual(commands, [201, 999, 101, 102].map(tabId => ({ type: 'close', tabId })));
    assert.deepEqual(removed, [101, 102]);
    assert.equal((await invoke('task', 103)).errorCode, 'inner_browser_tab_close_failed');
    assert.equal(tabs.has(103), true);
    manager.requestTabCommand = async () => { throw new Error('标签命令失败'); };
    assert.deepEqual(await invoke('task', 103), {
        ok: false, errorCode: 'inner_browser_operation_failed', error: '标签命令失败',
    });
    assert.equal(tabs.has(103), true);
    assert.deepEqual(removed, [101, 102]);
});

test('页签列表按标签栏顺序实时读取网页标题，未就绪或失效目标不使用占位标题', async () => {
    const f = fixture();
    const manager = f.managers.get('ses_a');
    const commands = [];
    manager.requestTabCommand = async command => {
        commands.push(structuredClone(command));
        return [102, 101, 103, 104];
    };
    manager.webviewContentsMap.set(43, 104);
    manager.activeTabId = null;
    let title = '中国铁路12306';
    f.allContents.get(41).title = title;
    f.allContents.get(42).title = '后台网页';
    for (const [sourceSessionId, errorCode] of [
        ['', 'inner_browser_session_required'], ['missing', 'inner_browser_session_not_found'],
    ]) assert.equal((await f.execute('browser_list_tabs', {}, sourceSessionId)).errorCode, errorCode);
    assert.equal((await f.execute('browser_list_tabs', { tabId: 101 })).errorCode, 'inner_browser_invalid_arguments');
    assert.deepEqual(commands, []);
    assert.deepEqual(structuredClone(await f.execute('browser_list_tabs')), { ok: true, tabs: [
        { tabId: 102, title: '后台网页' }, { tabId: 101, title }, { tabId: 103, title: '' }, { tabId: 104, title: '' },
    ] });
    title = '动态网页标题';
    f.allContents.get(41).title = title;
    f.allContents.get(42).destroyed = true;
    const updated = await f.execute('browser_list_tabs');
    assert.deepEqual(structuredClone(updated.tabs), [
        { tabId: 102, title: '' }, { tabId: 101, title }, { tabId: 103, title: '' }, { tabId: 104, title: '' },
    ]);
    assert.deepEqual(commands, [{ type: 'list' }, { type: 'list' }]);
    assert.deepEqual(f.resolvedSessions, []);
    assert.deepEqual(f.calls, []);
});

test('页签操作统一通过既有 HTTP 工具入口并等待执行结果', async () => {
    const start = MAIN_SOURCE.indexOf('      if (request.method === "POST" && url.pathname === INNER_BROWSER_TOOLS_PATH)');
    const end = MAIN_SOURCE.indexOf('      if (request.method === "POST" && url.pathname === "/inner-browser/show-takeover")', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const calls = [];
    const replies = [];
    for (const [tool, args] of [['browser_close_tab', { tabId: 101 }], ['browser_list_tabs', {}]]) {
        const input = { sourceSessionId: 'task', tool, args };
        const route = runInNewContext(`(async () => { ${MAIN_SOURCE.slice(start, end)} })`, {
            request: { method: 'POST' }, url: { pathname: '/inner-browser/tools/execute' }, response: {},
            INNER_BROWSER_TOOLS_PATH: '/inner-browser/tools/execute', readBody: async () => input,
            browserWindowManager: { automation: { async execute(body) { calls.push(body); return { ok: true }; } } },
            sendJsonResponse: (_response, status, body) => replies.push({ status, body: structuredClone(body) }),
        });
        await route();
        assert.deepEqual(calls.at(-1), input);
    }
    assert.deepEqual(replies, [{ status: 200, body: { ok: true } }, { status: 200, body: { ok: true } }]);
    assert.doesNotMatch(MAIN_SOURCE, /\/inner-browser\/close-tab/);
});

test("snapshot returns UIDs and click scrolls before dispatching a real mouse click", async () => {
    const f = fixture();
    const uid = await f.snapshotUid();
    const result = await f.execute("browser_click", { uid });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(f.calls.some((call) => call.method === "Accessibility.enable"), false);
    const input = f.calls.filter((call) => call.method === "Input.dispatchMouseEvent");
    assert.deepEqual(input.map((call) => call.params.type), ["mouseMoved", "mousePressed", "mouseReleased"]);
    assert.equal(input[1].params.x, 60);
    assert.equal(input[1].params.y, 40);
    assert.ok(f.calls.findIndex((call) => call.params.functionDeclaration?.includes("scrollIntoView")) < f.calls.indexOf(input[0]));
    assert.equal((await f.execute("browser_click", { uid })).errorCode, "inner_browser_snapshot_required");
    assert.equal(f.allContents.get(41).debugger.isAttached(), true);
});

test('坐标点击无需快照，支持零坐标并固定到当前会话的活动页', async () => {
    const f = fixture();
    f.managers.get('ses_a').activeTabId = 102;
    const result = await f.execute('browser_click', { x: 0, y: 0 });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.target_id, '102');
    assert.equal(result.x, 0);
    assert.equal(result.y, 0);
    assert.deepEqual(f.calls, [
        { id: 42, method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 0, y: 0 } },
        { id: 42, method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 0, y: 0, button: 'left', clickCount: 1 } },
        { id: 42, method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', x: 0, y: 0, button: 'left', clickCount: 1 } },
    ]);
    assert.equal((await f.execute('browser_click', { x: 20, y: 30 }, 'ses_b')).ok, true);
    assert.equal(f.calls.at(-1).id, 43);
});

test('点击拒绝缺失、混用和无效坐标，跨会话目标不会收到事件', async () => {
    const f = fixture();
    for (const args of [
        {}, { x: 0 }, { y: 0 }, { uid: 1, x: 0 }, { uid: 1, y: 0 }, { uid: 1, x: 0, y: 0 },
        { x: -1, y: 0 }, { x: 0, y: NaN }, { x: Infinity, y: 0 }, { x: '20', y: 30 },
        { uid: 0 }, { x: 0, y: 0, target_id: '201' },
    ]) {
        assert.equal((await f.execute('browser_click', args)).errorCode, 'inner_browser_invalid_arguments');
    }
    f.managers.get('ses_a').activeTabId = 201;
    assert.equal((await f.execute('browser_click', { x: 0, y: 0 })).errorCode, 'inner_browser_target_not_ready');
    assert.equal(f.calls.length, 0);
});

test('坐标点击成功或任一步骤失败均使旧快照失效，不重试且释放控制', async () => {
    for (const failure of [null, 'mouseMoved', 'mousePressed', 'mouseReleased']) {
        const f = fixture({ command: (method, params) => {
            if (method === 'Input.dispatchMouseEvent' && params.type === failure) throw new Error('click failed');
        } });
        const uid = await f.snapshotUid();
        const result = await f.execute('browser_click', { x: 200, y: 300 });
        assert.equal(result.ok, failure === null, JSON.stringify(result));
        if (failure) assert.equal(result.error, 'click failed');
        const events = f.calls.filter(call => call.method === 'Input.dispatchMouseEvent');
        assert.equal(events.length, failure === 'mouseMoved' ? 1 : failure === 'mousePressed' ? 2 : 3);
        assert.equal((await f.execute('browser_click', { uid })).errorCode, 'inner_browser_snapshot_required');
        assert.equal(f.managers.get('ses_a').display.internalControls.size, 0);
    }
});

test('滚动按当前会话活动页发送一次滚轮事件，并使旧快照失效', async () => {
    const f = fixture();
    const uid = await f.snapshotUid();
    const args = { x: 200, y: 300, deltaY: 500 };
    const result = await f.execute('browser_scroll', args);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.action, 'browser_scroll');
    assert.deepEqual(f.calls.filter(call => call.method === 'Input.dispatchMouseEvent'), [
        { id: 41, method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', ...args, deltaX: 0 } },
    ]);
    assert.equal((await f.execute('browser_click', { uid })).errorCode, 'inner_browser_snapshot_required');
    for (const delta of [{ deltaY: -500 }, { deltaX: 400, deltaY: 0 }]) {
        assert.equal((await f.execute('browser_scroll', { ...args, ...delta }, 'ses_b')).ok, true);
        assert.deepEqual(f.calls.at(-1), {
            id: 43, method: 'Input.dispatchMouseEvent',
            params: { type: 'mouseWheel', ...args, deltaX: 0, ...delta },
        });
    }
});

test('滚动拒绝无效参数和跨会话目标，不发送滚轮事件', async () => {
    const f = fixture();
    const args = { x: 200, y: 300, deltaY: 500 };
    for (const invalid of [
        {}, { x: 200, y: 300 }, { ...args, x: -1 }, { ...args, y: NaN },
        { ...args, deltaY: Infinity }, { ...args, deltaX: '400' },
        { ...args, target_id: '201' }, { ...args, sourceSessionId: 'ses_b' },
    ]) {
        assert.equal((await f.execute('browser_scroll', invalid)).errorCode, 'inner_browser_invalid_arguments');
    }
    f.managers.get('ses_a').activeTabId = 201;
    assert.equal((await f.execute('browser_scroll', args)).errorCode, 'inner_browser_target_not_ready');
    assert.equal(f.calls.length, 0);
});

test('滚动发送失败保留失败结果，旧快照仍失效且不重试', async () => {
    const f = fixture({ command: method => {
        if (method === 'Input.dispatchMouseEvent') throw new Error('wheel failed');
    } });
    const uid = await f.snapshotUid();
    const result = await f.execute('browser_scroll', { x: 200, y: 300, deltaY: 500 });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'wheel failed');
    assert.equal(f.calls.filter(call => call.method === 'Input.dispatchMouseEvent').length, 1);
    assert.equal((await f.execute('browser_click', { uid })).errorCode, 'inner_browser_snapshot_required');
    assert.equal(f.managers.get('ses_a').display.internalControls.size, 0);
});

test('snapshot 无隐藏内容时保留原有无障碍树和 uid', async () => {
    const f = fixture();
    const result = await f.execute('browser_snapshot');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.match(result.snapshot, /^\[\d+\] RootWebArea\n  \[\d+\] textbox "姓名"$/);
});

test('snapshot 附加隐藏内容但不分配操作 uid，可见元素仍能填写', async () => {
    const hiddenContent = '宽屏操作\ninput "宽屏字段"';
    const f = fixture({ hiddenContent });
    const result = await f.execute('browser_snapshot');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(result.snapshot.endsWith(`DOM 中隐藏的内容（仅供读取，无可操作 uid）：\n${hiddenContent}`));
    assert.equal([...result.snapshot.matchAll(/\[\d+\]/g)].length, 2);
    const uid = Number(result.snapshot.match(/\[(\d+)\] textbox/)[1]);
    assert.equal((await f.execute('browser_fill', { uid, value: 'visible' })).ok, true);
    assert.equal(f.calls.some(call => /^(Emulation\.|Input\.dispatchMouseEvent|Page\.captureScreenshot)/.test(call.method)), false);
});

test('隐藏内容读取期间文档变化，拒绝缓存不一致快照', async () => {
    const f = fixture({ command(method, params, contents) {
        if (method === 'Runtime.evaluate' && params.expression.includes('document.createTreeWalker')) {
            contents.documentId++;
            return { result: { type: 'string', value: '旧页面的隐藏内容' } };
        }
    } });
    assert.equal((await f.execute('browser_snapshot')).errorCode, 'inner_browser_snapshot_stale');
    assert.equal((await f.execute('browser_click', { uid: 1 })).errorCode, 'inner_browser_snapshot_required');
});

test('隐藏内容读取异常保留错误，不返回不完整快照', async () => {
    const f = fixture({ command(method) {
        if (method === 'Runtime.evaluate') return { exceptionDetails: { text: 'hidden read failed' } };
    } });
    assert.equal((await f.execute('browser_snapshot')).errorCode, 'inner_browser_javascript_error');
    assert.equal((await f.execute('browser_click', { uid: 1 })).errorCode, 'inner_browser_snapshot_required');
});

test("fill replaces text using the native setter, emits input/change and verifies Unicode text", async () => {
    const f = fixture();
    const uid = await f.snapshotUid();
    const result = await f.execute("browser_fill", { uid, value: "中文\nsecond line 😀" });
    assert.equal(result.ok, true, JSON.stringify(result));
    const insert = f.calls.find((call) => call.params.functionDeclaration?.includes("expectedValue"));
    assert.equal(insert.params.arguments[0].value, "中文\nsecond line 😀");
    assert.ok(f.calls.some((call) => call.params.functionDeclaration?.includes("HTMLInputElement.prototype")));
    assert.ok(f.calls.some((call) => call.params.functionDeclaration?.includes("new InputEvent('input'")));
    assert.ok(f.calls.some((call) => call.params.functionDeclaration?.includes("new Event('change'")));
});

test("UIDs cannot be reused on another target, after a new snapshot, navigation or layout change", async () => {
    const f = fixture();
    const oldUid = await f.snapshotUid();
    f.managers.get("ses_a").activeTabId = 102;
    assert.equal((await f.execute("browser_click", { uid: oldUid })).errorCode, "inner_browser_snapshot_stale");
    f.managers.get("ses_a").activeTabId = 101;
    await f.snapshotUid();
    assert.equal((await f.execute("browser_click", { uid: oldUid })).errorCode, "inner_browser_uid_not_found");
    const freshUid = await f.snapshotUid();
    f.allContents.get(41).documentId += 1;
    assert.equal((await f.execute("browser_click", { uid: freshUid })).errorCode, "inner_browser_snapshot_stale");
    const layoutUid = await f.snapshotUid();
    f.managers.get("ses_a").layoutRevision += 1;
    assert.equal((await f.execute("browser_fill", { uid: layoutUid, value: "x" })).errorCode, "inner_browser_snapshot_stale");
});

test("fill reports a failed write instead of success when the DOM does not retain the input", async () => {
    const f = fixture({ command: (method, params) => method === "Runtime.callFunctionOn" && params.functionDeclaration.includes("expectedValue")
        ? { result: { type: "boolean", value: false } } : undefined });
    const uid = await f.snapshotUid();
    assert.equal((await f.execute("browser_fill", { uid, value: "中文" })).errorCode, "inner_browser_fill_failed");
    assert.equal(f.allContents.get(41).debugger.isAttached(), true);
});

test("eval returns structured values, awaits promises and invalidates snapshots", async () => {
    const f = fixture();
    const uid = await f.snapshotUid();
    const result = await f.execute("browser_eval", { expression: "Promise.resolve({answer:42})" });
    assert.equal(result.ok, true);
    assert.deepEqual(result.value, { answer: 42 });
    assert.equal(f.calls.at(-1).params.awaitPromise, true);
    assert.equal((await f.execute("browser_click", { uid })).errorCode, "inner_browser_snapshot_required");
});

test("JavaScript exceptions are not reported as success", async () => {
    const f = fixture({ command: (method) => method === "Runtime.evaluate" ? { exceptionDetails: { text: "boom" } } : undefined });
    assert.equal((await f.execute("browser_eval", { expression: "throw 1" })).errorCode, "inner_browser_javascript_error");
    assert.equal(f.allContents.get(41).debugger.isAttached(), true);
});

test("截图保存独立文件，且不使当前 snapshot 失效", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lingxi-screenshot-test-"));
    try {
        const f = fixture({ screenshotDirectory: directory });
        const uid = await f.snapshotUid();
        const first = await f.execute("browser_screenshot");
        const second = await f.execute("browser_screenshot");
        assert.equal(first.ok, true, JSON.stringify(first));
        assert.notEqual(first.screenshot_path, second.screenshot_path);
        assert.equal(await readFile(first.screenshot_path, "utf8"), "PNG fixture");
        assert.equal((await f.execute("browser_click", { uid })).ok, true);
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test('接管显示不接受 URL 参数，输入策略保持原有校验', () => {
    assert.deepEqual(DEFAULT_BROWSER_CONNECTION_POLICY, { blockUserInput: true });
    for (const query of ['', 'showTakeoverButton=true', 'showTakeoverButton=false', 'showTakeoverButton=invalid']) {
        assert.deepEqual(parseBrowserConnectionPolicy(new URLSearchParams(query)), { blockUserInput: true });
    }
    assert.deepEqual(parseBrowserConnectionPolicy(new URLSearchParams('blockUserInput=false')), { blockUserInput: false });
    assert.throws(() => parseBrowserConnectionPolicy(new URLSearchParams('blockUserInput=invalid')));
    assert.throws(() => parseBrowserConnectionPolicy(new URLSearchParams('blockUserInput=true&blockUserInput=false')));
});

test('接管按钮仅由本会话 CDP 连接决定，最后一个连接断开后隐藏', async () => {
    const f = fixture();
    const display = f.managers.get('ses_a').display;
    assert.equal(display.getState().takeoverButtonVisible, false);
    await assert.rejects(display.beginManual(async () => {}), { code: 'inner_browser_takeover_unavailable' });
    const release = await display.acquireInternalControl();
    assert.equal(display.getState().inputBlocked, false);
    assert.equal(display.getState().takeoverButtonVisible, false);
    await display.registerConnection('first', DEFAULT_BROWSER_CONNECTION_POLICY);
    assert.equal(display.getState().inputBlocked, true);
    release();
    assert.equal(display.getState().inputBlocked, true);
    assert.equal(display.getState().takeoverButtonVisible, true);
    assert.equal(f.managers.get('ses_b').display.getState().takeoverButtonVisible, false);
    await display.registerConnection('second', { blockUserInput: false });
    display.unregisterConnection('first');
    assert.equal(display.getState().connectionCount, 1);
    assert.equal(display.getState().inputBlocked, false);
    assert.equal(display.getState().takeoverButtonVisible, true);
    display.unregisterConnection('second');
    assert.equal(display.getState().connectionCount, 0);
    assert.equal(display.getState().takeoverButtonVisible, false);
});

test('接管期间隐藏蓝色按钮，结束接管后根据连接状态恢复', async () => {
    const display = fixture().managers.get('ses_a').display;
    await display.registerConnection('tool', DEFAULT_BROWSER_CONNECTION_POLICY);
    await display.beginManual(async () => {
        assert.equal(display.getState().controlPhase, 'requesting-manual');
        assert.equal(display.getState().takeoverButtonVisible, false);
    });
    assert.equal(display.getState().controlPhase, 'manual');
    assert.equal(display.getState().inputBlocked, false);
    assert.equal(display.getState().takeoverButtonVisible, false);
    await display.endManual();
    assert.equal(display.getState().takeoverButtonVisible, true);
    await display.beginManual(async () => {});
    display.unregisterConnection('tool');
    assert.equal(display.getState().controlPhase, 'manual');
    await display.endManual();
    assert.equal(display.getState().controlPhase, 'idle');
    assert.equal(display.getState().takeoverButtonVisible, false);
});

test('接管准备失败后，按钮仍根据当前连接恢复', async () => {
    const display = fixture().managers.get('ses_a').display;
    await display.registerConnection('tool', DEFAULT_BROWSER_CONNECTION_POLICY);
    await assert.rejects(display.beginManual(async () => { throw new Error('prepare failed'); }), /prepare failed/);
    assert.equal(display.getState().takeoverButtonVisible, true);
    await assert.rejects(display.beginManual(async () => {
        display.unregisterConnection('tool');
        throw new Error('disconnected');
    }), /disconnected/);
    assert.equal(display.getState().takeoverButtonVisible, false);
});

test('内部截图允许手动输入，仍拒绝冲突命令和接管切换，释放后恢复', async () => {
    const f = fixture();
    const display = f.managers.get('ses_a').display;
    const finish = display.beginCommand('Runtime.evaluate');
    await assert.rejects(display.acquireInternalControl({ exclusive: true }), { code: 'inner_browser_control_busy' });
    finish();
    const release = await display.acquireInternalControl({ exclusive: true });
    assert.equal(display.getState().inputBlocked, false);
    assert.equal(display.getState().takeoverButtonVisible, false);
    assert.throws(() => display.beginCommand('Input.dispatchMouseEvent'), { code: 'inner_browser_control_busy' });
    await assert.rejects(display.acquireInternalControl(), { code: 'inner_browser_control_busy' });
    await assert.rejects(display.beginManual(async () => {}), { code: 'inner_browser_control_busy' });
    await assert.rejects(display.endManual(), { code: 'inner_browser_control_busy' });
    release();
    assert.equal(display.getState().inputBlocked, false);
    assert.equal(display.getState().takeoverButtonVisible, false);
    display.beginCommand('Runtime.evaluate')();
    assert.equal(display.commands.size, 0);
});

test('截图超时释放独占，迟到的图片不会写入文件', async () => {
    const directory = await mkdtemp(fileURLToPath(new URL('./browser-screenshot-test-', import.meta.url)));
    /** @type {(image: unknown) => void} */
    let complete = (_image) => assert.fail('截图尚未开始');
    const image = { isEmpty: () => false, toPNG: () => assert.fail('迟到的截图不得编码') };
    const f = fixture({
        timeoutMs: 30, screenshotDirectory: directory,
        captureScreenshot: () => new Promise(resolve => { complete = resolve; }),
    });
    try {
        const result = await f.execute('browser_screenshot');
        assert.equal(result.errorCode, 'inner_browser_operation_timeout');
        assert.equal(f.managers.get('ses_a').display.exclusiveControl, false);
        complete(image);
        await new Promise(resolve => setImmediate(resolve));
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test('截图执行器只接受空参数，拒绝范围和强制后台参数且不调用截图实现', async () => {
    const directory = await mkdtemp(fileURLToPath(new URL('./browser-screenshot-test-', import.meta.url)));
    const received = [];
    const f = fixture({
        screenshotDirectory: directory,
        captureScreenshot: (...args) => {
            const [, , assertActive] = args;
            assertActive();
            received.push(args.length);
            return { isEmpty: () => false, toPNG: () => Buffer.from('PNG fixture') };
        },
    });
    try {
        for (const args of [{ include_chrome: true }, { include_chrome: false }, { background: true }, { force_background: true }]) {
            const result = await f.execute('browser_screenshot', args);
            assert.equal(result.errorCode, 'inner_browser_invalid_arguments');
        }
        assert.deepEqual(received, []);
        const result = await f.execute('browser_screenshot', {});
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(await readFile(result.screenshot_path, 'utf8'), 'PNG fixture');
        assert.deepEqual(received, [3]);
    } finally { await rm(directory, { recursive: true, force: true }); }
});

function screenshotFixture() {
    const events = [];
    const image = { isEmpty: () => false };
    const bounds = { x: 700, y: 80, width: 430, height: 600 };
    const view = {
        fileDialog: null,
        bounds,
        visible: true,
        getBounds() { return this.bounds; },
        getVisible() { return this.visible; },
        setBounds() { assert.fail('截图不得调整视图尺寸'); },
        setVisible() { assert.fail('截图不得改变视图可见性'); },
        webContents: {
            executeJavaScript: async source => runInNewContext(source, {
                document: { querySelector: () => view.fileDialog },
            }),
            capturePage: async (...args) => {
                assert.deepEqual(structuredClone(args), [undefined, { stayHidden: true, stayAwake: true }]);
                events.push('shell-capture');
                return image;
            },
        },
    };
    const start = WINDOW_MANAGER_SOURCE.indexOf('    async captureCurrentViewport(');
    const end = WINDOW_MANAGER_SOURCE.indexOf('    /** 结束接管', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const manager = Object.assign(runInNewContext(`({ ${WINDOW_MANAGER_SOURCE.slice(start, end)} })`), {
        view, window: null, layoutRevision: 0,
    });
    const mainWindow = {
        contentView: { children: [view] }, visible: true, minimized: false, destroyed: false,
        isVisible() { return this.visible; },
        isMinimized() { return this.minimized; },
        isDestroyed() { return this.destroyed; },
    };
    const contents = {
        capturePage: async (...args) => {
            assert.deepEqual(structuredClone(args), [undefined, { stayHidden: true, stayAwake: true }]);
            events.push('page-capture');
            return image;
        },
    };
    return { manager, contents, mainWindow, bounds, events, image };
}

test('截图使用当前窄屏或宽屏视口，不移动或调整原生视图', async () => {
    for (const width of [430, 1600]) {
        const f = screenshotFixture();
        f.bounds.width = width;
        assert.equal(await f.manager.captureCurrentViewport(f.contents, () => {}), f.image);
        assert.deepEqual(f.manager.view.getBounds(), f.bounds);
        assert.ok(f.mainWindow.contentView.children.includes(f.manager.view));
        assert.equal(f.manager.view.getVisible(), true);
        assert.equal(f.manager.window, null);
        assert.equal(f.manager.layoutRevision, 0);
        assert.deepEqual(f.events, ['page-capture']);
    }
});

test('文件弹框打开时截取当前尺寸外壳，保留原弹框', async () => {
    const f = screenshotFixture();
    const dialog = {};
    f.manager.view.fileDialog = dialog;
    f.contents.capturePage = async () => assert.fail('有弹框时不得截取网页 guest');
    assert.equal(await f.manager.captureCurrentViewport(f.contents, () => {}), f.image);
    assert.equal(f.manager.view.fileDialog, dialog);
    assert.deepEqual(f.manager.view.getBounds(), f.bounds);
    assert.ok(f.mainWindow.contentView.children.includes(f.manager.view));
    assert.equal(f.manager.layoutRevision, 0);
    assert.deepEqual(f.events, ['shell-capture']);
});

test('后台、隐藏或最小化浏览器按当前状态截图，不显示窗口或切换宿主', async () => {
    for (const state of ['background', 'view-hidden', 'window-hidden', 'minimized']) {
        const f = screenshotFixture();
        if (state === 'background') f.mainWindow.contentView.children = [];
        if (state === 'view-hidden') f.manager.view.visible = false;
        if (state === 'window-hidden') f.mainWindow.visible = false;
        if (state === 'minimized') f.mainWindow.minimized = true;
        assert.equal(await f.manager.captureCurrentViewport(f.contents, () => {}), f.image);
        assert.deepEqual(f.events, ['page-capture']);
        assert.equal(f.mainWindow.visible, state !== 'window-hidden');
        assert.equal(f.mainWindow.minimized, state === 'minimized');
        assert.equal(f.manager.view.visible, state !== 'view-hidden');
        assert.equal(f.mainWindow.contentView.children.includes(f.manager.view), state !== 'background');
        assert.deepEqual(f.manager.view.getBounds(), f.bounds);
    }
});

test('截图查询和取帧期间隐藏视图，仍截取同一网页且不恢复展示', async () => {
    for (const phase of ['query', 'capture']) {
        const f = screenshotFixture();
        if (phase === 'query') {
            f.manager.view.webContents.executeJavaScript = async () => {
                f.manager.view.visible = false;
                return false;
            };
        } else {
            f.contents.capturePage = async () => {
                f.manager.view.visible = false;
                f.events.push('page-capture');
                return f.image;
            };
        }
        assert.equal(await f.manager.captureCurrentViewport(f.contents, () => {}), f.image);
        assert.equal(f.manager.view.visible, false);
        assert.deepEqual(f.events, ['page-capture']);
    }
});

test('截图失败保留原始错误，不改变页面展示或弹框', async () => {
    for (const dialog of [null, {}]) {
        const f = screenshotFixture();
        f.manager.view.fileDialog = dialog;
        const failure = new Error('capture failed');
        const target = dialog ? f.manager.view.webContents : f.contents;
        target.capturePage = async () => { throw failure; };
        await assert.rejects(f.manager.captureCurrentViewport(f.contents, () => {}), error => error === failure);
        assert.equal(f.manager.view.fileDialog, dialog);
        assert.deepEqual(f.manager.view.getBounds(), f.bounds);
        assert.ok(f.mainWindow.contentView.children.includes(f.manager.view));
        assert.equal(f.manager.view.getVisible(), true);
        assert.equal(f.manager.layoutRevision, 0);
    }
});

test("manual takeover allows all six tools and preserves the persistent debugger", async () => {
    const directory = await mkdtemp(fileURLToPath(new URL("./browser-takeover-test-", import.meta.url)));
    try {
        const f = fixture({ screenshotDirectory: directory });
        const debuggerClient = f.allContents.get(41).debugger;
        debuggerClient.attach();
        const manager = f.managers.get("ses_a");
        manager.takeoverActive = true;
        manager.display.phase = 'manual';
        assert.equal((await f.execute('browser_snapshot')).ok, true);
        assert.equal((await f.execute('browser_eval', {expression: '42'})).ok, true);
        assert.equal((await f.execute('browser_click', {uid: await f.snapshotUid()})).ok, true);
        assert.equal((await f.execute('browser_fill', {uid: await f.snapshotUid(), value: 'test'})).ok, true);
        assert.equal((await f.execute('browser_screenshot')).ok, true);
        assert.equal((await f.execute('browser_scroll', { x: 200, y: 300, deltaY: 500 })).ok, true);
        assert.equal(debuggerClient.isAttached(), true);
        assert.equal(manager.takeoverActive, true);
    } finally { await rm(directory, { recursive: true, force: true }); }
});

test("takeover during target resolution allows dispatch", async () => {
    const f = fixture();
    const manager = f.managers.get("ses_a");
    manager.getActiveTabId = async () => {
        manager.takeoverActive = true;
        manager.display.phase = 'manual';
        return 101;
    };
    assert.equal((await f.execute("browser_snapshot")).ok, true);
    assert.ok(f.calls.some(call => call.method === 'Accessibility.getFullAXTree'));
});

test("same-session operations can finish while another operation is awaiting a command", async () => {
    /** @type {(value: unknown) => void} */
    let release = () => assert.fail("Command has not started");
    /** @type {() => void} */
    let started = () => assert.fail("Ready promise has not initialized");
    const ready = new Promise(resolve => { started = () => resolve(undefined); });
    const f = fixture({ command: (method, params) => {
        if (method === "Runtime.evaluate" && params.expression === "pending") {
            return new Promise(resolve => { release = resolve; started(); });
        }
    } });
    const pending = f.execute("browser_eval", { expression: "pending" });
    await ready;
    try {
        assert.equal((await f.execute("browser_eval", { expression: "42" })).ok, true);
        assert.equal((await f.execute("browser_snapshot")).ok, true);
    } finally {
        release({ result: { type: "number", value: 1 } });
        assert.equal((await pending).ok, true);
    }
    assert.equal(f.allContents.get(41).debugger.listenerCount("detach"), 0);
});

test("takeover keeps an in-flight action and its following commands running", async () => {
    const takeoverEvent = "inner-browser-manual-takeover";
    /** @type {(value: unknown) => void} */
    let release = () => assert.fail("Command has not started");
    /** @type {() => void} */
    let started = () => assert.fail("Ready promise has not initialized");
    const ready = new Promise((resolve) => { started = () => resolve(undefined); });
    const f = fixture({ command: (method) => method === "DOM.getDocument" && f.calls.length === 1
        ? new Promise((resolve) => { release = resolve; started(); }) : undefined });
    const action = f.execute("browser_snapshot");
    await ready;
    f.managers.get("ses_a").display.phase = 'manual';
    f.managers.get("ses_a").view.webContents.emit(takeoverEvent);
    release({ root: { backendNodeId: 410 } });
    assert.equal((await action).ok, true);
    assert.ok(f.calls.some(call => call.method === 'Accessibility.getFullAXTree'));
    assert.equal(f.managers.get("ses_a").view.webContents.listenerCount(takeoverEvent), 0);
    assert.equal(f.allContents.get(41).debugger.isAttached(), true);
});

test("a snapshot remains usable when manual takeover starts without a layout change", async () => {
    const f = fixture();
    const uid = await f.snapshotUid();
    const manager = f.managers.get('ses_a');
    await manager.display.registerConnection('tool', DEFAULT_BROWSER_CONNECTION_POLICY);
    await manager.display.beginManual(async () => {});
    assert.equal((await f.execute('browser_fill', {uid, value: 'manual'})).ok, true);
    assert.equal(manager.display.phase, 'manual');
});

test("timeouts and target closure cancel actions without retries or leaked listeners", async () => {
    const f = fixture({ timeoutMs: 10, command: () => new Promise(() => {}) });
    const result = await f.execute("browser_snapshot");
    assert.equal(result.errorCode, "inner_browser_operation_timeout");
    assert.equal(f.calls.length, 1);
    const contents = f.allContents.get(41);
    assert.equal(contents.debugger.isAttached(), true);
    assert.equal(contents.debugger.listenerCount("detach"), 0);
    assert.equal(contents.listenerCount("destroyed"), 0);
    const action = f.execute("browser_snapshot");
    setImmediate(() => { contents.destroyed = true; contents.emit("destroyed"); });
    assert.equal((await action).errorCode, "inner_browser_target_not_found");
});

test("resolution has a deadline and a late active-page response cannot dispatch an action", async () => {
    const f = fixture({ timeoutMs: 10 });
    /** @type {(value: number) => void} */
    let release = () => assert.fail("Target resolution has not started");
    f.managers.get("ses_a").getActiveTabId = () => new Promise((resolve) => { release = resolve; });
    assert.equal((await f.execute("browser_snapshot")).errorCode, "inner_browser_operation_timeout");
    release(101);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.calls.length, 0);
    assert.equal(f.allContents.get(41).debugger.isAttached(), false);
});

/**
 * 构造只绑定单个 guest 的 CDP 连接，并注入 SSO 桥以验证命令不会改选其他页面。
 * @param {boolean} takeoverActive
 * @param {(input: unknown, navigate: (url: string) => Promise<void>) => Promise<object>} navigateSsoByUrl
 * @param {(url: string) => Promise<object>} matchSystemUrl
 */
function cdpFixture(
    takeoverActive = false,
    navigateSsoByUrl = async () => assert.fail("Unexpected SSO navigation"),
    matchSystemUrl = async () => assert.fail("Unexpected SSO lookup"),
) {
    const calls = [];
    const responses = [];
    const targetCommands = [];
    let attached = false;
    const debuggerClient = Object.assign(new EventEmitter(), {
        isAttached: () => attached,
        attach() { attached = true; },
        async sendCommand(method, params) { calls.push({ method, params: structuredClone(params) }); return { value: 42 }; },
    });
    const contents = Object.assign(new EventEmitter(), { id: 41, debugger: debuggerClient, isDestroyed: () => false });
    const eventSource = Object.assign(new EventEmitter(), { isDestroyed: () => false });
    const manager = Object.setPrototypeOf({
        takeoverActive, view: { webContents: eventSource },
        idleSince: performance.now(), activeOperations: 0,
        webviewContentsMap: new Map([[41, 101]]),
        async requestTabCommand(command) {
            targetCommands.push(structuredClone(command));
            return 202;
        },
    }, windowManagerPrototype());
    manager.display = new BrowserDisplayState('ses_a', state => manager.display.ack(state.instanceId, state.revision));
    if (takeoverActive) manager.display.phase = 'manual';
    const ws = Object.assign(new EventEmitter(), {
        OPEN: 1, readyState: 1,
        send(message) { responses.push(JSON.parse(message)); },
        close() { ws.readyState = 3; ws.emit("close"); },
    });
    handleWsConnection.call({ port: 0, browserWindowManager: {
        navigateSsoByUrl, matchSsoUrl: matchSystemUrl,
    } }, ws, contents, manager);
    return { ws, calls, responses, manager, debuggerClient, eventSource, contents, targetCommands,
        async sendCommand(method = "Runtime.evaluate", params = /** @type {Record<string, unknown>} */ ({ expression: "42" })) {
            ws.emit("message", Buffer.from(JSON.stringify({ id: 1, method, params })));
            await new Promise((resolve) => setImmediate(resolve));
        },
    };
}

test('原有 CDP 关闭页签沿用统一清理，成功只发布一次销毁事件，失败保留目标', async () => {
    for (const accepted of [true, false]) {
        const f = cdpFixture();
        f.manager.requestTabCommand = async command => {
            f.targetCommands.push(structuredClone(command));
            return accepted;
        };
        await f.sendCommand('Target.setDiscoverTargets', { discover: true });
        await f.sendCommand('Target.closeTarget', { targetId: '101' });
        assert.deepEqual(f.responses.filter(response => response.result?.success !== undefined), [{ id: 1, result: { success: accepted } }]);
        assert.deepEqual(f.targetCommands, [{ type: 'close', tabId: 101 }]);
        assert.equal(f.manager.webviewContentsMap.has(41), !accepted);
        assert.equal(f.responses.filter(response => response.event === 'Target.targetDestroyed').length, accepted ? 1 : 0);
        f.ws.close();
    }
});

// 这组三个用例共同锁定成功地址不外泄、业务错误可读和非法协议提前拒绝三条边界。
test("SSO system listing forwards omitted and explicit refresh options", async () => {
    const start = APP_SOURCE.indexOf("    listSsoSystems(");
    const end = APP_SOURCE.indexOf("    /**", start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const listSsoSystems = runInNewContext(`({ ${APP_SOURCE.slice(start, end)} }).listSsoSystems`);
    const calls = [];
    const result = { ok: true, systems: [] };
    const manager = {
        innerBrowserSso: {
            listSystems: async (options) => {
                calls.push(structuredClone(options));
                return result;
            },
        },
    };
    for (const options of [undefined, {}, { forceRefresh: false }, { forceRefresh: true }]) {
        assert.equal(await listSsoSystems.call(manager, options), result);
    }
    assert.deepEqual(calls, [
        { forceRefresh: false }, { forceRefresh: false },
        { forceRefresh: false }, { forceRefresh: true },
    ]);
});

function openUrlFixture(existing = true) {
    const start = APP_SOURCE.indexOf("    normalizeInnerBrowserUrl(");
    const end = APP_SOURCE.indexOf("    /** 返回单点系统列表", start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    const methods = runInNewContext(`new (class { ${APP_SOURCE.slice(start, end)} })()`, {
        URL, Error, INNER_BROWSER_OPENED_CHANNEL,
    });
    const commands = [];
    const creations = [];
    const notifications = [];
    const requests = [];
    const windowManager = Object.setPrototypeOf({
        display: new BrowserDisplayState('ses_fixture', () => {}),
        idleSince: performance.now(), activeOperations: 0,
        async requestTabCommand(command) {
            commands.push(structuredClone(command));
            return 101;
        },
        async createAndNavigateTab() { assert.fail("The URL-logging tab method must not be used"); },
    }, windowManagerPrototype());
    const sso = new InnerBrowserSso({ systemListEnabled: true, request: async () => assert.fail("Unexpected network request") });
    const manager = {
        normalizeInnerBrowserUrl: methods.normalizeInnerBrowserUrl,
        openUrl: methods.openUrl,
        openUrlWithSso: methods.openUrlWithSso,
        activeWindowId: null,
        windowManagerMap: new Map(existing ? [["ses_fixture", windowManager]] : []),
        mainWindow: {
            isDestroyed: () => false,
            webContents: { send(...args) { notifications.push(args); } },
        },
        createBrowser(windowId, url) {
            creations.push({ windowId, url });
            this.windowManagerMap.set(windowId, windowManager);
            this.activeWindowId = windowId;
            return windowManager;
        },
        innerBrowserSso: sso,
        navigateSsoByUrl(input, navigate) { return sso.navigateByUrl(input, navigate); },
    };
    const pageUrl = "https://office.example.com/workbench";
    const ticketUrl = `${pageUrl}?ticket=fixture-ticket-secret`;
    const systems = [{ id: 1, urlPattern: pageUrl, urlDesc: null }];
    return { manager, windowManager, sso, commands, creations, notifications, requests, pageUrl, ticketUrl, systems };
}

for (const options of [{}, { forceRefresh: true }]) {
    test(`SSO system list defaults to empty without backend access, refresh=${!!options.forceRefresh}`, async () => {
        let calls = 0;
        const unexpectedCall = () => { calls += 1; throw new Error("Unexpected backend access"); };
        const sso = new InnerBrowserSso({
            resolveToken: unexpectedCall,
            resolveOrigin: unexpectedCall,
            request: unexpectedCall,
        });
        assert.deepEqual(await sso.listSystems(options), { ok: true, systems: [] });
        assert.equal(calls, 0);
    });
}

test("SSO system list switch takes precedence over an existing cache", async () => {
    let requests = 0;
    const sso = new InnerBrowserSso({
        systemListEnabled: true,
        resolveToken: async () => "fixture-token",
        resolveOrigin: () => "https://gateway.example.com",
        request: async () => {
            requests += 1;
            return new Response(JSON.stringify({ code: 200, data: [
                { id: 1, urlPattern: "https://office.example.com/", urlDesc: null },
            ] }));
        },
    });
    assert.equal((await sso.listSystems()).systems.length, 1);
    sso.systemListEnabled = false;
    assert.deepEqual(await sso.listSystems(), { ok: true, systems: [] });
    assert.deepEqual(await sso.listSystems({ forceRefresh: true }), { ok: true, systems: [] });
    assert.equal((await sso.matchSystemUrl("https://office.example.com/")).errorCode,
        "inner_browser_sso_system_not_found");
    assert.equal(requests, 1);
});

for (const existing of [true, false]) for (const sameTab of [undefined, false, true]) {
    test(`openUrlWithSso opens the original URL without backend access when disabled, existing=${existing}, sameTab=${sameTab}`, async () => {
        const f = openUrlFixture(existing);
        let requests = 0;
        f.manager.innerBrowserSso = new InnerBrowserSso({
            resolveToken: async () => { requests += 1; return "fixture-token"; },
            resolveOrigin: () => "https://gateway.example.com",
            request: async () => { requests += 1; throw new Error("Unexpected backend access"); },
        });
        const result = await f.manager.openUrlWithSso("ses_fixture", f.pageUrl, sameTab);
        assert.deepEqual(structuredClone(result), {
            ok: true, windowId: "ses_fixture", url: f.pageUrl,
            sso: { used: false, reasonCode: "inner_browser_sso_system_not_found",
                message: "该地址未匹配到单点登录系统。" },
        });
        assert.equal(requests, 0);
        assert.deepEqual(f.commands, existing ? [{ type: sameTab ? "navigate" : "create", url: f.pageUrl }] : []);
        assert.deepEqual(f.creations, existing ? [] : [{ windowId: "ses_fixture", url: f.pageUrl }]);
    });
}

for (const existing of [true, false]) for (const sameTab of [undefined, false, true]) {
    test(`openUrlWithSso opens an SSO address in ${existing ? "an existing" : "a new"} session browser, sameTab=${sameTab}`, async (t) => {
        const f = openUrlFixture(existing);
        t.mock.method(f.sso, "postData", async (path, body) => {
            f.requests.push({ path, body: structuredClone(body) });
            return path.endsWith("/list") ? f.systems : f.ticketUrl;
        });
        const result = await f.manager.openUrlWithSso(" ses_fixture ", "office.example.com/workbench", sameTab);
        assert.deepEqual(structuredClone(result), {
            ok: true, windowId: "ses_fixture", url: f.pageUrl, sso: { used: true },
        });
        assert.deepEqual(f.requests, [
            { path: "/coecenter/mw/sso/url/list", body: {} },
            { path: "/coecenter/mw/sso/url/generate", body: { url: f.pageUrl } },
        ]);
        assert.deepEqual(f.commands, existing ? [{ type: sameTab ? "navigate" : "create", url: f.ticketUrl }] : []);
        assert.deepEqual(f.creations, existing ? [] : [{ windowId: "ses_fixture", url: f.ticketUrl }]);
        assert.equal(f.manager.activeWindowId, "ses_fixture");
        assert.deepEqual(f.notifications, [[INNER_BROWSER_OPENED_CHANNEL, "ses_fixture"]]);
        assert.equal(JSON.stringify(result).includes("fixture-ticket-secret"), false);
    });
}

test("openUrlWithSso opens the original address on matching, listing or generation failures", async (t) => {
    for (const failure of ["unmatched", "ambiguous", "list", "generate", "invalid-generated-url"]) {
        const f = openUrlFixture();
        t.mock.method(f.sso, "postData", async (path, body) => {
            f.requests.push({ path, body: structuredClone(body) });
            if (path.endsWith("/list")) {
                if (failure === "list") throw new Error(`List unavailable: ${f.ticketUrl}`);
                if (failure === "unmatched") return [];
                if (failure === "ambiguous") return [...f.systems, { ...f.systems[0], id: 2 }];
                return f.systems;
            }
            if (failure === "generate") throw new Error(`Generation unavailable: ${f.ticketUrl}`);
            return "file:///private.txt";
        });
        const result = await f.manager.openUrlWithSso("ses_fixture", f.pageUrl);
        const reasons = {
            unmatched: "inner_browser_sso_system_not_found",
            ambiguous: "inner_browser_sso_system_ambiguous",
            list: "inner_browser_sso_failed",
            generate: "inner_browser_sso_generate_failed",
            "invalid-generated-url": "inner_browser_sso_generate_failed",
        };
        assert.equal(result.ok, true);
        assert.equal(result.url, f.pageUrl);
        assert.equal(result.sso.used, false);
        assert.equal(result.sso.reasonCode, reasons[failure]);
        assert.equal(typeof result.sso.message, "string");
        assert.equal(f.requests.length, failure === "generate" || failure === "invalid-generated-url" ? 2 : 1);
        assert.deepEqual(f.commands, [{ type: "create", url: f.pageUrl }]);
        assert.equal(f.notifications.length, 1);
        assert.equal(JSON.stringify(result).includes("fixture-ticket-secret"), false);
    }
});

test("openUrlWithSso handles unexpected lookup and generation exceptions with direct opening", async (t) => {
    for (const operation of ["lookup", "generate"]) {
        const f = openUrlFixture();
        if (operation === "lookup") {
            t.mock.method(f.sso, "matchSystemUrl", async () => { throw new Error(f.ticketUrl); });
        } else {
            t.mock.method(f.sso, "postData", async () => f.systems);
            t.mock.method(f.manager, "navigateSsoByUrl", async () => { throw new Error(f.ticketUrl); });
        }
        const result = await f.manager.openUrlWithSso("ses_fixture", f.pageUrl);
        assert.equal(result.ok, true);
        assert.equal(result.sso.reasonCode, operation === "lookup"
            ? "inner_browser_sso_systems_unavailable" : "inner_browser_sso_generate_failed");
        assert.deepEqual(f.commands, [{ type: "create", url: f.pageUrl }]);
        assert.equal(JSON.stringify(result).includes("fixture-ticket-secret"), false);
    }
});

test("openUrlWithSso does not open another tab after SSO opening fails", async (t) => {
    for (const existing of [true, false]) {
        const f = openUrlFixture(existing);
        t.mock.method(f.sso, "postData", async (path) => path.endsWith("/list") ? f.systems : f.ticketUrl);
        const attempts = [];
        if (existing) {
            t.mock.method(f.windowManager, "requestTabCommand", async (command) => {
                attempts.push(structuredClone(command));
                throw new Error(`Opening failed: ${f.ticketUrl}`);
            });
        } else {
            t.mock.method(f.manager, "createBrowser", (windowId, url) => {
                attempts.push({ windowId, url });
                return null;
            });
        }
        const result = await f.manager.openUrlWithSso("ses_fixture", f.pageUrl);
        assert.deepEqual(structuredClone(result), { ok: false, error: "单点地址打开失败。" });
        assert.equal(attempts.length, 1);
        assert.equal(attempts[0].url, f.ticketUrl);
        assert.equal(f.notifications.length, 0);
        assert.equal(JSON.stringify(result).includes("fixture-ticket-secret"), false);
    }
});

test("openUrlWithSso rejects invalid input before lookup and reports direct-opening failures", async (t) => {
    const f = openUrlFixture();
    t.mock.method(f.sso, "postData", async () => { f.requests.push("list"); return []; });
    for (const [windowId, url] of [["", f.pageUrl], [null, f.pageUrl], ["ses_fixture", ""],
        ["ses_fixture", "file:///private.txt"], ["ses_fixture", "http://"]]) {
        assert.equal((await f.manager.openUrlWithSso(windowId, url)).ok, false);
    }
    assert.equal(f.requests.length, 0);
    assert.equal(f.commands.length, 0);
    t.mock.method(f.windowManager, "requestTabCommand", async () => { throw new Error("Tab unavailable"); });
    const result = await f.manager.openUrlWithSso("ses_fixture", f.pageUrl);
    assert.deepEqual(structuredClone(result), { ok: false, error: "Tab unavailable" });
    assert.equal(f.notifications.length, 0);
});

test("openUrl still opens generated addresses directly without invoking SSO again", async () => {
    const f = openUrlFixture();
    const result = await f.manager.openUrl("ses_fixture", f.ticketUrl);
    assert.equal(result.ok, true);
    assert.deepEqual(f.commands, [{ type: "create", url: f.ticketUrl }]);
    assert.equal(f.notifications.length, 1);
});

test('当前页签导航保留单点失败降级，拒绝非法参数且页签不可用时不重试', async (t) => {
    for (const failure of ['list', 'generate']) {
        const f = openUrlFixture();
        t.mock.method(f.sso, 'postData', async path => {
            if (path.endsWith('/list') && failure !== 'list') return f.systems;
            throw new Error('单点请求失败');
        });
        assert.equal((await f.manager.openUrlWithSso('ses_fixture', f.pageUrl, true)).ok, true);
        assert.deepEqual(f.commands, [{ type: 'navigate', url: f.pageUrl }]);
    }
    const f = openUrlFixture();
    t.mock.method(f.sso, 'matchSystemUrl', async () => ({ ok: false }));
    for (const sameTab of ['true', null, 0])
        assert.equal((await f.manager.openUrlWithSso('ses_fixture', f.pageUrl, sameTab)).ok, false);
    assert.equal(f.commands.length, 0);
    t.mock.method(f.windowManager, 'requestTabCommand', async command => {
        f.commands.push(structuredClone(command));
        return false;
    });
    assert.deepEqual(structuredClone(await f.manager.openUrlWithSso('ses_fixture', f.pageUrl, true)), {
        ok: false, error: '当前页签尚未就绪。',
    });
    assert.deepEqual(f.commands, [{ type: 'navigate', url: f.pageUrl }]);
    assert.equal(f.creations.length, 0);
    assert.equal(f.notifications.length, 0);
});

test("open-url HTTP route reads the tool session and invokes automatic SSO opening", async (t) => {
    const f = openUrlFixture();
    t.mock.method(f.sso, "postData", async (path) => path.endsWith("/list") ? f.systems : f.ticketUrl);
    const start = MAIN_SOURCE.indexOf('      if (request.method === "POST" && url.pathname === "/inner-browser/open-url")');
    const end = MAIN_SOURCE.indexOf('      if (request.method === "POST" && url.pathname === INNER_BROWSER_TOOLS_PATH)', start);
    assert.notEqual(start, -1);
    assert.notEqual(end, -1);
    let reads = 0;
    const replies = [];
    const route = runInNewContext(`(async () => { ${MAIN_SOURCE.slice(start, end)} })`, {
        request: { method: "POST" }, url: { pathname: "/inner-browser/open-url" }, response: {},
        browserWindowManager: f.manager,
        readBody: async () => {
            reads += 1;
            return { sourceSessionId: " ses_fixture ", url: f.pageUrl, sameTab: true };
        },
        sendJsonResponse: (_response, status, body) => replies.push({ status, body: structuredClone(body) }),
    });
    await route();
    assert.equal(reads, 1);
    assert.deepEqual(replies, [{ status: 200, body: {
        ok: true, windowId: "ses_fixture", url: f.pageUrl, sso: { used: true },
    } }]);
    assert.deepEqual(f.commands, [{ type: "navigate", url: f.ticketUrl }]);
});

test("SSO system HTTP route reads refresh options and refreshes only for boolean true", async () => {
    const methodStart = APP_SOURCE.indexOf("    listSsoSystems(");
    const methodEnd = APP_SOURCE.indexOf("    /**", methodStart);
    assert.notEqual(methodStart, -1);
    assert.notEqual(methodEnd, -1);
    const listSsoSystems = runInNewContext(`({ ${APP_SOURCE.slice(methodStart, methodEnd)} }).listSsoSystems`);
    const routeStart = MAIN_SOURCE.indexOf('      if (request.method === "POST" && url.pathname === "/inner-browser/sso/systems")');
    const routeEnd = MAIN_SOURCE.indexOf('      if (request.method === "POST" && url.pathname === "/inner-browser/sso/open")', routeStart);
    assert.notEqual(routeStart, -1);
    assert.notEqual(routeEnd, -1);
    let requests = 0;
    let reads = 0;
    let input = {};
    const replies = [];
    const sso = new InnerBrowserSso({
        resolveToken: async () => "fixture-token",
        systemListEnabled: true,
        resolveOrigin: () => "https://gateway.example.com",
        request: async () => new Response(JSON.stringify({
            code: 200, data: [{ id: ++requests, urlPattern: "https://office.example.com/", urlDesc: null }],
        })),
    });
    const manager = { innerBrowserSso: sso, listSsoSystems };
    const route = runInNewContext(`(async () => { ${MAIN_SOURCE.slice(routeStart, routeEnd)} })`, {
        request: { method: "POST" }, url: { pathname: "/inner-browser/sso/systems" }, response: {},
        browserWindowManager: manager,
        readBody: async () => { reads += 1; return input; },
        sendJsonResponse: (_response, status, body) => {
            assert.equal(status, 200);
            replies.push(body);
        },
    });
    for (const [body, expectedRequests] of [
        [{}, 1], [{ forceRefresh: false }, 1], [{ forceRefresh: true }, 2],
        [{ forceRefresh: "true" }, 2], [{ forceRefresh: 1 }, 2], [{}, 2],
    ]) {
        input = body;
        await route();
        assert.equal(requests, expectedRequests);
        assert.equal(replies.at(-1).ok, true);
        assert.equal(replies.at(-1).systems[0].id, expectedRequests);
    }
    assert.equal(reads, 6);
});

test("SSO URL navigation posts the page address and keeps the generated address internal", async () => {
    const pageUrl = "https://oa.example.test/workbench";
    const ticketUrl = "https://oa.example.test/workbench?ticket=secret";
    const requests = [];
    const sso = new InnerBrowserSso({
        resolveToken: async () => "token",
        systemListEnabled: true,
        resolveOrigin: () => "https://gateway.example.test",
        request: async (url, input) => {
            requests.push({ url: url.href, input });
            const data = url.pathname.endsWith('/list')
                ? [{ id: 1, urlPattern: pageUrl, urlDesc: null }]
                : ticketUrl;
            return new Response(JSON.stringify({ code: 200, data }), {
                headers: { "Content-Type": "application/json" },
            });
        },
    });
    const f = cdpFixture(false, (input, navigate) => sso.navigateByUrl(input, navigate),
        (url) => sso.matchSystemUrl(url));
    await f.sendCommand("Page.navigateWithSso", { url: pageUrl });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, "https://gateway.example.test/mw2yunxi/coecenter/mw/sso/url/list");
    assert.equal(requests[0].input.body, '{}');
    assert.equal(requests[1].url, "https://gateway.example.test/mw2yunxi/coecenter/mw/sso/url/generate");
    assert.equal(requests[1].input.body, JSON.stringify({ url: pageUrl }));
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].method, "Page.navigate");
    assert.equal(f.calls[0].params.url, ticketUrl);
    assert.deepEqual(f.responses, [{ id: 1, result: { success: true, sso: { used: true } } }]);
    // debugger 收到 ticket 地址，但同一次 CDP 响应不得包含它。
    assert.equal(JSON.stringify(f.responses).includes(ticketUrl), false);
    f.ws.close();
});

test("SSO URL generation failure falls back to the original address without leaking backend data", async () => {
    const pageUrl = "https://oa.example.test/workbench";
    const ticketUrl = `${pageUrl}?ticket=secret`;
    const requests = [];
    const sso = new InnerBrowserSso({
        resolveToken: async () => "token",
        systemListEnabled: true,
        resolveOrigin: () => "https://gateway.example.test",
        request: async (url) => {
            requests.push(url.pathname);
            const body = url.pathname.endsWith('/list')
                ? { code: 200, data: [{ id: 1, urlPattern: pageUrl, urlDesc: null }] }
                : { code: 500, msg: ticketUrl };
            return new Response(JSON.stringify(body), {
                headers: { "Content-Type": "application/json" },
            });
        },
    });
    const f = cdpFixture(false, (input, navigate) => sso.navigateByUrl(input, navigate),
        (url) => sso.matchSystemUrl(url));
    await f.sendCommand("Page.navigateWithSso", { url: pageUrl });
    assert.deepEqual(requests, [
        '/mw2yunxi/coecenter/mw/sso/url/list', '/mw2yunxi/coecenter/mw/sso/url/generate',
    ]);
    assert.deepEqual(f.calls, [{ method: "Page.navigate", params: { url: pageUrl } }]);
    assert.deepEqual(f.responses, [{ id: 1, result: {
        success: true, sso: { used: false, reasonCode: 'inner_browser_sso_generate_failed',
            message: '获取单点登录地址失败，已直接访问原地址。' },
    } }]);
    assert.equal(JSON.stringify(f.responses).includes(ticketUrl), false);
    f.ws.close();
});

test("SSO URL navigation rejects invalid parameters", async () => {
    for (const params of [
        {}, { url: '' }, { url: 'bad-url' }, { url: "file:///etc/passwd" },
        { url: 'https://user:pass@oa.example.test/' },
        { url: 'https://oa.example.test/', directAccess: 'true' },
        { url: 'https://oa.example.test/', directAccess: 1 },
        { url: 'https://oa.example.test/', directAccess: null },
        { url: 'https://oa.example.test/', unexpected: true },
    ]) {
        let lookups = 0;
        let generations = 0;
        const f = cdpFixture(false,
            async () => { generations += 1; return { ok: true }; },
            async () => { lookups += 1; return { ok: true }; });
        await f.sendCommand("Page.navigateWithSso", params);
        assert.equal(lookups, 0);
        assert.equal(generations, 0);
        assert.deepEqual(f.calls, []);
        assert.deepEqual(f.responses, [{ id: 1, error: {
            code: -32602,
            message: "url must be a valid HTTP or HTTPS address and directAccess must be a boolean",
        } }]);
        f.ws.close();
    }
});

test("directAccess skips both SSO lookup and generation", async () => {
    let lookups = 0;
    let generations = 0;
    const f = cdpFixture(false,
        async () => { generations += 1; return { ok: true }; },
        async () => { lookups += 1; return { ok: true }; });
    const url = 'https://oa.example.test/workbench';
    await f.sendCommand('Page.navigateWithSso', { url, directAccess: true });
    assert.equal(lookups, 0);
    assert.equal(generations, 0);
    assert.deepEqual(f.calls, [{ method: 'Page.navigate', params: { url } }]);
    assert.deepEqual(f.responses, [{ id: 1, result: {
        success: true, sso: { used: false, reasonCode: 'direct_access_requested', message: '已按要求直接访问地址。' },
    } }]);
    f.ws.close();
});

test("directAccess false matches the URL before generation and is not forwarded to the generator", async () => {
    const url = 'https://oa.example.test/workbench';
    const ticketUrl = `${url}?ticket=secret`;
    const steps = [];
    const f = cdpFixture(false,
        async (input, navigate) => {
            steps.push('generate');
            assert.deepEqual(structuredClone(input), { url });
            await navigate(ticketUrl);
            return { ok: true };
        },
        async (input) => { steps.push('match'); assert.equal(input, url); return { ok: true }; });
    await f.sendCommand('Page.navigateWithSso', { url, directAccess: false });
    assert.deepEqual(steps, ['match', 'generate']);
    assert.deepEqual(f.calls, [{ method: 'Page.navigate', params: { url: ticketUrl } }]);
    assert.deepEqual(f.responses, [{ id: 1, result: { success: true, sso: { used: true } } }]);
    assert.equal(JSON.stringify(f.responses).includes(ticketUrl), false);
    f.ws.close();
});

test("an unmatched URL navigates directly and reports why SSO was unavailable", async () => {
    const url = 'https://oa.example.test/workbench';
    const requests = [];
    const sso = new InnerBrowserSso({
        resolveToken: async () => 'token', resolveOrigin: () => 'https://gateway.example.test',
        systemListEnabled: true,
        request: async (address) => {
            requests.push(address.pathname);
            return new Response(JSON.stringify({ code: 200, data: [
                { id: 1, urlPattern: 'https://other.example.test/', urlDesc: null },
            ] }));
        },
    });
    const f = cdpFixture(false, async () => assert.fail('Unexpected SSO generation'),
        (address) => sso.matchSystemUrl(address));
    await f.sendCommand('Page.navigateWithSso', { url });
    assert.deepEqual(requests, ['/mw2yunxi/coecenter/mw/sso/url/list']);
    assert.deepEqual(f.calls, [{ method: 'Page.navigate', params: { url } }]);
    assert.deepEqual(f.responses, [{ id: 1, result: {
        success: true, sso: { used: false, reasonCode: 'inner_browser_sso_system_not_found',
            message: '该地址未匹配到单点登录系统。' },
    } }]);
    f.ws.close();
});

test("list transport failures navigate directly and return the list failure information", async () => {
    const url = 'https://oa.example.test/workbench';
    const sso = new InnerBrowserSso({
        resolveToken: async () => 'token', resolveOrigin: () => 'https://gateway.example.test',
        request: async () => { throw new Error('backend unavailable'); },
        systemListEnabled: true,
    });
    const f = cdpFixture(false, async () => assert.fail('Unexpected SSO generation'),
        (address) => sso.matchSystemUrl(address));
    await f.sendCommand('Page.navigateWithSso', { url });
    assert.deepEqual(f.calls, [{ method: 'Page.navigate', params: { url } }]);
    assert.deepEqual(f.responses, [{ id: 1, result: {
        success: true, sso: { used: false, reasonCode: 'inner_browser_sso_failed', message: '单点登录操作失败。' },
    } }]);
    f.ws.close();
});

test("unexpected lookup exceptions navigate directly with a fixed failure reason", async () => {
    const url = 'https://oa.example.test/workbench';
    const f = cdpFixture(false, async () => assert.fail('Unexpected SSO generation'),
        async () => { throw new Error('private error'); });
    await f.sendCommand('Page.navigateWithSso', { url });
    assert.deepEqual(f.calls, [{ method: 'Page.navigate', params: { url } }]);
    assert.deepEqual(f.responses, [{ id: 1, result: {
        success: true, sso: { used: false, reasonCode: 'inner_browser_sso_systems_unavailable',
            message: '无法获取单点登录系统列表。' },
    } }]);
    f.ws.close();
});

test("generation network failures and invalid generated addresses fall back exactly once", async () => {
    const url = 'https://oa.example.test/workbench';
    for (const generate of [
        async () => { throw new Error('network failed'); },
        async () => new Response(JSON.stringify({ code: 200, data: 'file:///secret' })),
    ]) {
        const sso = new InnerBrowserSso({
            resolveToken: async () => 'token', resolveOrigin: () => 'https://gateway.example.test',
            request: async (address) => address.pathname.endsWith('/list')
                ? new Response(JSON.stringify({ code: 200, data: [{ id: 1, urlPattern: url, urlDesc: null }] }))
                : generate(),
            systemListEnabled: true,
        });
        const f = cdpFixture(false, (input, navigate) => sso.navigateByUrl(input, navigate),
            (address) => sso.matchSystemUrl(address));
        await f.sendCommand('Page.navigateWithSso', { url });
        assert.deepEqual(f.calls, [{ method: 'Page.navigate', params: { url } }]);
        assert.deepEqual(f.responses, [{ id: 1, result: {
            success: true, sso: { used: false, reasonCode: 'inner_browser_sso_generate_failed',
                message: '获取单点登录地址失败，已直接访问原地址。' },
        } }]);
        f.ws.close();
    }
});

test("SSO navigation errors do not retry the original URL or expose the ticket", async (t) => {
    const url = 'https://oa.example.test/workbench';
    const ticketUrl = `${url}?ticket=secret`;
    for (const mode of ['errorText', 'reject']) {
        const f = cdpFixture(false,
            async (_input, navigate) => {
                try { await navigate(ticketUrl); return { ok: true }; }
                catch { return { ok: false, error: ticketUrl }; }
            },
            async () => ({ ok: true }));
        t.mock.method(f.debuggerClient, 'sendCommand', async (method, params) => {
            f.calls.push({ method, params: structuredClone(params) });
            if (mode === 'reject') throw new Error(ticketUrl);
            return { errorText: ticketUrl };
        });
        await f.sendCommand('Page.navigateWithSso', { url });
        assert.deepEqual(f.calls, [{ method: 'Page.navigate', params: { url: ticketUrl } }]);
        assert.deepEqual(f.responses, [{ id: 1, error: { code: -32000, message: '单点地址导航失败。' } }]);
        assert.equal(JSON.stringify(f.responses).includes(ticketUrl), false);
        f.ws.close();
    }
});

test("direct navigation failures return a CDP error instead of reporting success", async (t) => {
    const f = cdpFixture();
    t.mock.method(f.debuggerClient, 'sendCommand', async (method, params) => {
        f.calls.push({ method, params: structuredClone(params) });
        return { errorText: 'navigation failed' };
    });
    await f.sendCommand('Page.navigateWithSso', { url: 'https://oa.example.test/', directAccess: true });
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.responses, [{ id: 1, error: { code: -32000, message: '网页导航失败。' } }]);
    f.ws.close();
});

test("a closed connection or destroyed target cannot navigate after a pending lookup", async (t) => {
    for (const mode of ['closed', 'destroyed']) {
        /** @type {{ complete?: (result: object) => void }} */
        const lookup = {};
        let generations = 0;
        const f = cdpFixture(false,
            async (_input, navigate) => {
                generations += 1;
                try { await navigate('https://oa.example.test/?ticket=secret'); return { ok: true }; }
                catch { return { ok: false }; }
            },
            () => new Promise((resolve) => { lookup.complete = resolve; }));
        await f.sendCommand('Page.navigateWithSso', { url: 'https://oa.example.test/' });
        if (mode === 'closed') f.ws.close();
        else t.mock.method(f.contents, 'isDestroyed', () => true);
        assert.ok(lookup.complete);
        lookup.complete({ ok: false, errorCode: 'inner_browser_sso_system_not_found', error: 'not found' });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(generations, 0);
        assert.deepEqual(f.calls, []);
        assert.deepEqual(f.responses, mode === 'closed' ? []
            : [{ id: 1, error: { code: -32000, message: '网页导航失败。' } }]);
        f.ws.close();
    }
});

test("Target.createTarget directAccess skips SSO and creates through the tab command channel", async () => {
    const url = 'https://oa.example.test/workbench';
    let lookups = 0;
    let generations = 0;
    const f = cdpFixture(false,
        async () => { generations += 1; return { ok: true }; },
        async () => { lookups += 1; return { ok: true }; });
    await f.sendCommand('Target.createTarget', { url, directAccess: true, background: false });
    assert.equal(lookups, 0);
    assert.equal(generations, 0);
    assert.deepEqual(f.targetCommands, [{ type: 'create', url }]);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.responses, [{ id: 1, result: {
        status: true, targetId: '202',
        sso: { used: false, reasonCode: 'direct_access_requested', message: '已按要求直接访问地址。' },
    } }]);
    f.ws.close();
});

test("Target.createTarget creates blank pages without SSO when the URL is omitted or about:blank", async () => {
    for (const params of [undefined, {}, { url: 'about:blank' }, { url: ' about:blank ', directAccess: false }]) {
        let lookups = 0;
        let generations = 0;
        const f = cdpFixture(false,
            async () => { generations += 1; return { ok: true }; },
            async () => { lookups += 1; return { ok: true }; });
        f.ws.emit('message', Buffer.from(JSON.stringify({ id: 1, method: 'Target.createTarget', params })));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(lookups, 0);
        assert.equal(generations, 0);
        assert.deepEqual(f.targetCommands, [{ type: 'create', url: 'about:blank' }]);
        assert.deepEqual(f.responses, [{ id: 1, result: {
            status: true, targetId: '202',
            sso: { used: false, reasonCode: 'sso_not_applicable', message: '空白页无需单点登录。' },
        } }]);
        f.ws.close();
    }
});

test("Target.createTarget defaults to SSO and never exposes generated addresses in responses or logs", async () => {
    const url = 'https://oa.example.test/workbench';
    const ticketUrl = `${url}?ticket=target-secret`;
    for (const params of [{ url }, { url, directAccess: false }]) {
        const requests = [];
        const sso = new InnerBrowserSso({
            resolveToken: async () => 'token', resolveOrigin: () => 'https://gateway.example.test',
            systemListEnabled: true,
            request: async (address, input) => {
                requests.push({ path: address.pathname, body: JSON.parse(input.body) });
                const data = address.pathname.endsWith('/list')
                    ? [{ id: 1, urlPattern: url, urlDesc: null }]
                    : ticketUrl;
                return new Response(JSON.stringify({ code: 200, data }));
            },
        });
        const logStart = CDP_LOGS.length;
        const f = cdpFixture(false, (input, navigate) => sso.navigateByUrl(input, navigate),
            (address) => sso.matchSystemUrl(address));
        await f.sendCommand('Target.createTarget', params);
        assert.deepEqual(requests, [
            { path: '/mw2yunxi/coecenter/mw/sso/url/list', body: {} },
            { path: '/mw2yunxi/coecenter/mw/sso/url/generate', body: { url } },
        ]);
        assert.deepEqual(f.targetCommands, [{ type: 'create', url: ticketUrl }]);
        assert.deepEqual(f.calls, []);
        assert.deepEqual(f.responses, [{ id: 1, result: { status: true, targetId: '202', sso: { used: true } } }]);
        assert.equal(JSON.stringify(f.responses).includes(ticketUrl), false);
        assert.equal(JSON.stringify(CDP_LOGS.slice(logStart)).includes(ticketUrl), false);
        f.ws.close();
    }
});

test("Target.createTarget creates the original URL once when it does not match an SSO configuration", async () => {
    const url = 'https://oa.example.test/workbench';
    const requests = [];
    const sso = new InnerBrowserSso({
        resolveToken: async () => 'token', resolveOrigin: () => 'https://gateway.example.test',
        systemListEnabled: true,
        request: async (address) => {
            requests.push(address.pathname);
            return new Response(JSON.stringify({ code: 200, data: [] }));
        },
    });
    const f = cdpFixture(false, async () => assert.fail('Unexpected generation'),
        (address) => sso.matchSystemUrl(address));
    await f.sendCommand('Target.createTarget', { url });
    assert.deepEqual(requests, ['/mw2yunxi/coecenter/mw/sso/url/list']);
    assert.deepEqual(f.targetCommands, [{ type: 'create', url }]);
    assert.deepEqual(f.responses, [{ id: 1, result: {
        status: true, targetId: '202', sso: { used: false,
            reasonCode: 'inner_browser_sso_system_not_found', message: '该地址未匹配到单点登录系统。' },
    } }]);
    f.ws.close();
});

test("Target.createTarget list failures and lookup exceptions create directly with the failure reason", async () => {
    const url = 'https://oa.example.test/workbench';
    const sso = new InnerBrowserSso({
        resolveToken: async () => 'token', resolveOrigin: () => 'https://gateway.example.test',
        request: async () => { throw new Error('private list failure'); },
        systemListEnabled: true,
    });
    for (const mode of ['listFailure', 'lookupException']) {
        const f = cdpFixture(false, async () => assert.fail('Unexpected generation'),
            async (address) => {
                if (mode === 'lookupException') throw new Error('private lookup failure');
                return sso.matchSystemUrl(address);
            });
        await f.sendCommand('Target.createTarget', { url });
        assert.deepEqual(f.targetCommands, [{ type: 'create', url }]);
        const ssoInfo = mode === 'listFailure'
            ? { used: false, reasonCode: 'inner_browser_sso_failed', message: '单点登录操作失败。' }
            : { used: false, reasonCode: 'inner_browser_sso_systems_unavailable', message: '无法获取单点登录系统列表。' };
        assert.deepEqual(f.responses, [{ id: 1, result: { status: true, targetId: '202', sso: ssoInfo } }]);
        f.ws.close();
    }
});

test("Target.createTarget generation failures create the original URL exactly once", async () => {
    const url = 'https://oa.example.test/workbench';
    for (const generate of [
        async () => { throw new Error('network failed'); },
        async () => new Response(JSON.stringify({ code: 500, msg: `${url}?ticket=private` })),
        async () => new Response(JSON.stringify({ code: 200, data: 'file:///secret' })),
    ]) {
        const sso = new InnerBrowserSso({
            resolveToken: async () => 'token', resolveOrigin: () => 'https://gateway.example.test',
            request: async (address) => address.pathname.endsWith('/list')
                ? new Response(JSON.stringify({ code: 200, data: [{ id: 1, urlPattern: url, urlDesc: null }] }))
                : generate(),
            systemListEnabled: true,
        });
        const f = cdpFixture(false, (input, navigate) => sso.navigateByUrl(input, navigate),
            (address) => sso.matchSystemUrl(address));
        await f.sendCommand('Target.createTarget', { url });
        assert.deepEqual(f.targetCommands, [{ type: 'create', url }]);
        assert.deepEqual(f.responses, [{ id: 1, result: {
            status: true, targetId: '202', sso: { used: false,
                reasonCode: 'inner_browser_sso_generate_failed', message: '获取单点登录地址失败，已直接访问原地址。' },
        } }]);
        f.ws.close();
    }
});

test("Target.createTarget rejects invalid parameters before lookup, generation or creation", async () => {
    for (const params of [
        { url: '' }, { url: 'bad-url' }, { url: 'file:///secret' }, { url: 'about:other' },
        { url: 'https://user:pass@oa.example.test/' }, { url: 123 },
        { url: 'https://oa.example.test/', directAccess: 'true' },
        { url: 'https://oa.example.test/', directAccess: 1 },
        { url: 'https://oa.example.test/', directAccess: null },
    ]) {
        let lookups = 0;
        let generations = 0;
        const f = cdpFixture(false,
            async () => { generations += 1; return { ok: true }; },
            async () => { lookups += 1; return { ok: true }; });
        await f.sendCommand('Target.createTarget', params);
        assert.equal(lookups, 0);
        assert.equal(generations, 0);
        assert.deepEqual(f.targetCommands, []);
        assert.deepEqual(f.responses, [{ id: 1, error: {
            code: -32602,
            message: 'url must be about:blank or a valid HTTP or HTTPS address and directAccess must be a boolean',
        } }]);
        f.ws.close();
    }
});

test("Target.createTarget creation errors do not create a second target or expose ticket addresses", async (t) => {
    const url = 'https://oa.example.test/workbench';
    const ticketUrl = `${url}?ticket=target-private`;
    for (const mode of ['reject', 'invalidId']) {
        const f = cdpFixture(false,
            async (_input, navigate) => {
                try { await navigate(ticketUrl); return { ok: true }; }
                catch { return { ok: false, error: ticketUrl }; }
            },
            async () => ({ ok: true }));
        t.mock.method(f.manager, 'requestTabCommand', async (command) => {
            f.targetCommands.push(structuredClone(command));
            if (mode === 'reject') throw new Error(ticketUrl);
            return 0;
        });
        const logStart = CDP_LOGS.length;
        await f.sendCommand('Target.createTarget', { url });
        assert.deepEqual(f.targetCommands, [{ type: 'create', url: ticketUrl }]);
        assert.deepEqual(f.responses, [{ id: 1, error: { code: -32000, message: '单点标签页创建失败。' } }]);
        assert.equal(JSON.stringify(f.responses).includes(ticketUrl), false);
        assert.equal(JSON.stringify(CDP_LOGS.slice(logStart)).includes(ticketUrl), false);
        f.ws.close();
    }
    const direct = cdpFixture();
    t.mock.method(direct.manager, 'requestTabCommand', async (command) => {
        direct.targetCommands.push(structuredClone(command));
        throw new Error('private creation error');
    });
    await direct.sendCommand('Target.createTarget', { url, directAccess: true });
    assert.deepEqual(direct.targetCommands, [{ type: 'create', url }]);
    assert.deepEqual(direct.responses, [{ id: 1, error: { code: -32000, message: '新建标签页失败。' } }]);
    direct.ws.close();
});

test("Target.createTarget cannot create after the connection closes or its host is destroyed", async (t) => {
    for (const mode of ['closed', 'destroyed']) {
        /** @type {{ complete?: (result: object) => void }} */
        const lookup = {};
        let generations = 0;
        const f = cdpFixture(false,
            async () => { generations += 1; return { ok: true }; },
            () => new Promise((resolve) => { lookup.complete = resolve; }));
        await f.sendCommand('Target.createTarget', { url: 'https://oa.example.test/' });
        if (mode === 'closed') f.ws.close();
        else t.mock.method(f.eventSource, 'isDestroyed', () => true);
        assert.ok(lookup.complete);
        lookup.complete({ ok: false, errorCode: 'inner_browser_sso_system_not_found', error: 'not found' });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(generations, 0);
        assert.deepEqual(f.targetCommands, []);
        assert.deepEqual(f.responses, mode === 'closed' ? []
            : [{ id: 1, error: { code: -32000, message: '新建标签页失败。' } }]);
        f.ws.close();
    }
});

test("CDP accepts a new connection and executes commands during manual takeover", async () => {
    const f = cdpFixture(true);
    assert.equal(f.ws.readyState, f.ws.OPEN);
    assert.equal(f.debuggerClient.isAttached(), true);
    await f.sendCommand();
    assert.deepEqual(f.responses, [{ id: 1, result: { value: 42 } }]);
    assert.equal(f.calls.length, 1);
    f.ws.close();
});

test('CDP 拒绝证书豁免且不会发送给真实 debugger', async () => {
    for (const method of ['Security.setIgnoreCertificateErrors', 'Security.setOverrideCertificateErrors', 'Security.handleCertificateError', 'Browser.setIgnoreCertificateErrors', 'Target.exposeDevToolsProtocol']) {
        const f = cdpFixture();
        await f.sendCommand(method, { ignore: true });
        assert.equal(f.calls.length, 0);
        assert.equal(f.responses[0].error.code, -32000);
        f.ws.close();
    }
});

test('CDP 转发中的证书豁免也被拒绝，正常转发仍执行', async () => {
    const f = cdpFixture();
    const params = { sessionId: 'guest', message: JSON.stringify({ id: 7,
        method: 'Security.setIgnoreCertificateErrors', params: { ignore: true } }) };
    await f.sendCommand('Target.sendMessageToTarget', { sessionId: 'guest',
        message: JSON.stringify({ method: 'Target.sendMessageToTarget', params }) });
    assert.equal(f.calls.length, 0);
    assert.equal(f.responses[0].error.code, -32000);
    await f.sendCommand('Target.sendMessageToTarget', { sessionId: 'guest',
        message: JSON.stringify({ method: 'Page.navigate', params: { url: 'https://example.com/' } }) });
    assert.equal(f.calls.length, 1);
    f.ws.close();
});

test('重复登记同一 guest 不回传证书快照，避免渲染更新循环', () => {
    const start = WINDOW_MANAGER_SOURCE.indexOf('    registerWebviewTarget(');
    const end = WINDOW_MANAGER_SOURCE.indexOf('    /**', start);
    const register = runInNewContext(`({ ${WINDOW_MANAGER_SOURCE.slice(start, end)} }).registerWebviewTarget`, {
        log: { info() {} }, TARGET_CREATED_EVENT, TARGET_DESTROYED_EVENT,
    });
    const notifications = [];
    const manager = Object.setPrototypeOf({
        display: new BrowserDisplayState('ses_fixture', () => {}),
        view: { webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false }) },
        webviewContentsMap: new Map(),
        certificateTrust: { getState: id => ({ id }) },
        notifyCertificateState(id, state) { notifications.push({ id, state }); },
    }, windowManagerPrototype());
    register.call(manager, 100, { id: 1 });
    register.call(manager, 100, { id: 1 });
    assert.equal(notifications.length, 1);
    register.call(manager, 100, { id: 2 });
    assert.equal(notifications.length, 2);
    assert.equal(manager.webviewContentsMap.has(1), false);
});

test("CDP keeps an existing connection usable when manual takeover starts", async () => {
    const f = cdpFixture();
    f.manager.takeoverActive = true;
    f.manager.display.phase = 'manual';
    f.eventSource.emit("inner-browser-manual-takeover");
    assert.equal(f.ws.readyState, f.ws.OPEN);
    await f.sendCommand();
    assert.deepEqual(f.responses, [{ id: 1, result: { value: 42 } }]);
    assert.equal(f.calls.length, 1);
    assert.equal(f.manager.takeoverActive, true);
    f.ws.close();
});

test("closed CDP connections ignore commands and remove only their listeners", async () => {
    const f = cdpFixture(true);
    f.ws.close();
    await f.sendCommand();
    assert.equal(f.calls.length, 0);
    assert.equal(f.eventSource.listenerCount(TARGET_CREATED_EVENT), 0);
    assert.equal(f.eventSource.listenerCount(TARGET_DESTROYED_EVENT), 0);
    assert.equal(f.debuggerClient.listenerCount("detach"), 0);
    assert.equal(f.debuggerClient.isAttached(), true);
});
