import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from "node:vm";
import test from "node:test";
import { BrowserDisplayState, browserDisplayError } from '../browser/display-state.mjs';
import { DEFAULT_BROWSER_CONNECTION_POLICY } from '@openwork/types/inner-browser-display';
import * as browserChannels from '../browser/constants.mjs';
import { createBrowserApi, INNER_BROWSER_OPENED_CHANNEL } from "./browser.mjs";
import { INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL, INNER_BROWSER_OPEN_URL_CHANNEL, INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL,
  INNER_BROWSER_CERTIFICATE_STATE_CHANNEL, INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL } from "../browser/constants.mjs";

test('首屏绘制脚本仅在主框架观察内容绘制，通知前立即释放观察器', async () => {
  const source = await readFile(new URL('../browser/guest-preload.cjs', import.meta.url), 'utf8');
  const calls = [];
  let observer;
  class PaintObserver {
    constructor(callback) {this.callback = callback; observer = this;}
    observe(options) {calls.push(['observe', structuredClone(options)]);}
    disconnect() {calls.push(['disconnect']);}
  }
  const context = {
    require: name => {
      assert.equal(name, 'electron');
      return {ipcRenderer: {sendToHost: (...args) => calls.push(['send', ...args])}};
    },
    process: {isMainFrame: false}, location: {href: 'https://example.com/'},
    document: {querySelector: selector => {
      assert.equal(selector, 'link[rel~="icon"]');
      return {href: 'https://example.com/icon.ico'};
    }},
    PerformanceObserver: PaintObserver,
  };
  runInNewContext(source, context);
  assert.equal(observer, undefined, '子框架不创建观察器');
  context.process.isMainFrame = true;
  runInNewContext(source, {...context});
  assert.deepEqual(calls, [['observe', {type: 'paint', buffered: true}]]);
  observer.callback({getEntries: () => [{name: 'first-paint'}]});
  assert.equal(calls.length, 1, '只有背景绘制时继续保留遮罩');
  observer.callback({getEntries: () => [{name: 'first-contentful-paint'}]});
  assert.deepEqual(calls, [
    ['observe', {type: 'paint', buffered: true}], ['disconnect'],
    ['send', 'first-contentful-paint', 'https://example.com/', 'https://example.com/icon.ico'],
  ]);
  context.document.querySelector = () => null;
  runInNewContext(source, {...context});
  observer.callback({getEntries: () => [{name: 'first-contentful-paint'}]});
  assert.deepEqual(calls.at(-1), ['send', 'first-contentful-paint', 'https://example.com/', undefined]);
});

test('网页提示订阅转发打开与关闭，回复只提交请求标识和选择', async () => {
  const ipcRenderer = new EventEmitter();
  const calls = [];
  const api = createBrowserApi({ipcRenderer, invoke: async (...args) => {calls.push(args);}});
  const updates = [];
  const unsubscribe = api.onPageDialogOpened(update => updates.push(update));
  const opened = {requestId: 'dialog-1', webContentsId: 11, type: 'confirm', message: '继续？'};
  const closed = {requestId: 'dialog-1', type: 'closed'};
  ipcRenderer.emit(browserChannels.INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL, {}, opened);
  ipcRenderer.emit(browserChannels.INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL, {}, closed);
  unsubscribe();
  ipcRenderer.emit(browserChannels.INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL, {}, opened);
  assert.deepEqual(updates, [opened, closed]);
  assert.equal(ipcRenderer.listenerCount(browserChannels.INNER_BROWSER_PAGE_DIALOG_OPENED_CHANNEL), 0);
  await api.answerPageDialog('dialog-1', false);
  assert.deepEqual(calls, [[browserChannels.INNER_BROWSER_PAGE_DIALOG_ANSWER_CHANNEL, 'dialog-1', false]]);
});

test('网页提示保留同步回调，取消只影响所属标签且请求只能回复一次', async () => {
  const source = await readFile(new URL('../browser/window-manager.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('    interceptPageDialogs(contents) {');
  const end = source.indexOf('    /** 通过 CDP 截获 guest file input', start);
  let nextId = 0;
  const Manager = runInNewContext(`(class {${source.slice(start, end)}})`, {
    randomUUID: () => `dialog-${++nextId}`, browserDisplayError, ...browserChannels,
  });
  const manager = new Manager();
  const updates = [];
  const replies = [];
  manager.pendingPageDialogs = new Map();
  manager.view = {webContents: {isDestroyed: () => false, send: (_channel, update) => updates.push(update)}};
  const guest = id => {
    const contents = new EventEmitter();
    contents.id = id;
    contents.on('-run-dialog', () => assert.fail('不得调用系统弹框'));
    manager.interceptPageDialogs(contents);
    return contents;
  };
  const first = guest(11), second = guest(12);
  first.emit('-run-dialog', {dialogType: 'confirm', messageText: '继续？'}, (...args) => replies.push(args));
  second.emit('-run-dialog', {dialogType: 'alert', messageText: '提示'}, (...args) => replies.push(args));
  assert.equal(replies.length, 0);
  manager.answerPageDialog('dialog-1', true);
  assert.deepEqual(replies, [[true, '']]);
  assert.throws(() => manager.answerPageDialog('dialog-1', false));
  first.emit('-cancel-dialogs');
  assert.equal(manager.pendingPageDialogs.size, 1);
  second.emit('did-start-navigation', {}, 'https://example.com/', true, true);
  assert.equal(manager.pendingPageDialogs.size, 1);
  second.emit('did-start-navigation', {}, 'https://example.com/', false, true);
  assert.equal(manager.pendingPageDialogs.size, 0);
  second.emit('-run-dialog', {dialogType: 'alert', messageText: '关闭'}, (...args) => replies.push(args));
  second.emit('destroyed');
  assert.deepEqual(replies, [[true, ''], [false, ''], [false, '']]);
  assert.equal(manager.pendingPageDialogs.size, 0);
  assert.deepEqual(updates.filter(update => update.type === 'closed').map(update => update.requestId), ['dialog-1', 'dialog-2', 'dialog-3']);
});

test('证书状态订阅释放监听，两步确认仅提交 tab、版本与确认标识', async () => {
  const ipcRenderer = new EventEmitter();
  const calls = [];
  const api = createBrowserApi({ ipcRenderer, invoke: async (...args) => { calls.push(args); return { ok: true, approved: false }; } });
  const updates = [];
  const unsubscribe = api.onCertificateStateChanged(update => updates.push(update));
  const update = { tabId: 1, state: { kind: 'certificate-error', canTrust: true, revision: 2 } };
  ipcRenderer.emit(INNER_BROWSER_CERTIFICATE_STATE_CHANNEL, {}, update);
  unsubscribe();
  ipcRenderer.emit(INNER_BROWSER_CERTIFICATE_STATE_CHANNEL, {}, update);
  assert.deepEqual(updates, [update]);
  assert.equal(ipcRenderer.listenerCount(INNER_BROWSER_CERTIFICATE_STATE_CHANNEL), 0);
  await api.getCertificateTrustPrompt(1, 2);
  await api.trustCertificate(1, 2, 'confirmation-1');
  assert.deepEqual(calls, [
    [INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL, { action: 'prepare', tabId: 1, revision: 2 }],
    [INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL, { action: 'approve', tabId: 1, revision: 2, confirmationId: 'confirmation-1' }],
  ]);
});

test('证书信任入口拒绝子框架、跨会话和未登记标签', async () => {
  const source = await readFile(new URL('../browser/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('    setIpc() {');
  const end = source.indexOf('    getDisplayManager(', start);
  const handlers = new Map();
  const frame = {};
  const sender = { id: 7, mainFrame: frame };
  const session = {};
  const guest = { id: 11, hostWebContents: sender, session, isDestroyed: () => false };
  const approvals = [];
  const manager = { view: { webContents: { session } }, webviewContentsMap: new Map([[11, 101]]),
    certificateTrust: {
      prepare: () => ({ hostname: 'office.example', fingerprint: 'synthetic', confirmationId: 'confirmation-1' }),
      async approve(...args) { approvals.push(args); return true; },
    } };
  Object.setPrototypeOf(manager, WindowManager.prototype);
  guestContents.set(11, guest);
  const register = runInNewContext(`({ ${source.slice(start, end)} }).setIpc`, {
    INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL, Number,
    webContents: { fromId: id => id === 11 ? guest : null },
    browserDisplayError: (_code, message) => new Error(message),
  });
  register.call({ innerBrowserIpcMain: { handle(channel, handler) { handlers.set(channel, handler); } },
    findWindowManagerBySenderId: id => id === 7 ? manager : null,
    registerDownloadIpc() {}, registerFileChooserIpc() {}, registerTargetIpc() {}, registerTakeoverIpc() {}, registerDisplayIpc() {} });
  const invoke = handlers.get(INNER_BROWSER_TRUST_CERTIFICATE_CHANNEL);
  const request = { action: 'approve', tabId: 101, revision: 2, confirmationId: 'confirmation-1' };
  const event = { sender, senderFrame: frame };
  assert.equal((await invoke(event, request)).approved, true);
  assert.deepEqual(approvals, [[11, 2, 'confirmation-1']]);
  assert.equal((await invoke(event, { action: 'prepare', tabId: 101, revision: 2 })).prompt.hostname, 'office.example');
  await assert.rejects(invoke(event, { ...request, action: 'unknown' }));
  await assert.rejects(invoke(event, { ...request, confirmationId: undefined }));
  await assert.rejects(invoke({ ...event, senderFrame: {} }, request));
  await assert.rejects(invoke({ ...event, senderFrame: {} }, { ...request, action: 'prepare' }));
  await assert.rejects(invoke({ ...event, sender: { id: 8, mainFrame: frame } }, request));
  await assert.rejects(invoke(event, { tabId: 102, revision: 2 }));
  guest.session = {};
  await assert.rejects(invoke(event, request));
  assert.equal(approvals.length, 1);
});

test("file chooser notifications preserve the request and unsubscribe cleanly", () => {
  const ipcRenderer = new EventEmitter();
  const api = createBrowserApi({ ipcRenderer, invoke: () => assert.fail("Notifications must not navigate") });
  const requests = [];
  const request = { requestId: "chooser-1", multiple: true };
  const unsubscribe = api.onFileChooserOpened((value) => requests.push(value));
  ipcRenderer.emit(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL, {}, request);
  unsubscribe();
  ipcRenderer.emit(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL, {}, { requestId: "chooser-2" });
  assert.deepEqual(requests, [request]);
  assert.equal(ipcRenderer.listenerCount(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL), 0);
});

test("URL requests retain their owning session", async () => {
  const calls = [];
  const api = createBrowserApi({ ipcRenderer: new EventEmitter(), invoke: async (...args) => { calls.push(args); return { ok: true }; } });
  assert.deepEqual(await api.openUrl("ses_background", "https://example.com/"), { ok: true });
  assert.deepEqual(calls, [[INNER_BROWSER_OPEN_URL_CHANNEL, { windowId: "ses_background", url: "https://example.com/" }]]);
});

const managerSource = await readFile(new URL('../browser/window-manager.mjs', import.meta.url), 'utf8');
test('异步标签交接完成前保持端口，失败时返回错误并关闭端口', async () => {
  const ipcRenderer = new EventEmitter();
  const api = createBrowserApi({ipcRenderer, invoke() {}});
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const replies = [];
  const port = {postMessage: value => replies.push(value), close: () => replies.push('closed')};
  const unsubscribe = api.onTabCommand(async () => { await gate; return 7; });
  ipcRenderer.emit(browserChannels.INNER_BROWSER_TAB_COMMAND_CHANNEL, {ports:[port]}, {type:'startup-apply'});
  assert.deepEqual(replies, []);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies, [{ok:true,value:7},'closed']);
  unsubscribe();
  replies.length=0;
  const remove = api.onTabCommand(async () => { throw new Error('交接失败'); });
  ipcRenderer.emit(browserChannels.INNER_BROWSER_TAB_COMMAND_CHANNEL, {ports:[port]}, {type:'startup-apply'});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies, [{ok:false,error:'交接失败'},'closed']);
  remove();
});
const guestContents = new Map();
class HiddenHost extends EventEmitter {
  contentView = { children: [], addChildView(view) { this.children.push(view); } };
  isDestroyed() { return false; }
  setIgnoreMouseEvents() {}
}
const WindowManager = runInNewContext(`${managerSource.slice(managerSource.indexOf('export class WindowManager')).replace('export class', 'class')}; WindowManager`, {
  ...browserChannels, BrowserDisplayState, browserDisplayError, BrowserWindow: HiddenHost, process, performance,
  AbortController, AbortSignal, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: timer => clearTimeout(timer),
  webContents: { fromId: id => guestContents.get(id) },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 800, height: 600 } }) },
  existsSync, isAbsolute,
  INNER_BROWSER_REQUEST_MANUAL_TAKEOVER_CHANNEL: 'manual',
  log: { info() {}, error() {} },
});
const appSource = await readFile(new URL('../browser/app.mjs', import.meta.url), 'utf8');
const BrowserIpcPrototype = runInNewContext(`(${appSource.slice(appSource.indexOf('export class BrowserWindowManager'),
  appSource.indexOf('export const browserWindowManager')).replace('export class', 'class')}).prototype`, {
  ...browserChannels, browserDisplayError, Error, log: { info() {}, error() {} },
  webContents: { fromId: id => guestContents.get(id) },
});
const handlerStart = appSource.indexOf('this.innerBrowserIpcMain.handle(INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL');
assert.notEqual(handlerStart, -1);
const handlerEnd = appSource.indexOf('\n        });', handlerStart);
assert.notEqual(handlerEnd, -1);
const registerPresentation = runInNewContext(`(function () { ${appSource.slice(handlerStart, handlerEnd + '\n        });'.length)} })`, {
  INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL, log: { info() {}, error() {} },
});

async function presentationFixture() {
  const operations = [];
  const children = [];
  const view = { webContents: { isDestroyed: () => false, emit: () => operations.push('takeover'), executeJavaScript: async () => {} },
    setVisible: value => operations.push(['visible', value]), getBounds: () => ({ x: 0, y: 0, width: 400, height: 300 }) };
  const contentView = initial => ({ children: initial,
    addChildView(child) { this.children.push(child); operations.push('attach'); },
    removeChildView(child) { this.children.splice(this.children.indexOf(child), 1); operations.push('detach'); },
  });
  const main = { isDestroyed: () => false, contentView: contentView(children), webContents: { send: () => operations.push('manual') } };
  const manager = Object.assign(Object.create(WindowManager.prototype), {
    windowId: 'ses-a', view, automationEpoch: 0, mainBounds: {}, maxSize: { width: 800, height: 600 }, webviewContentsMap: new Map(),
    startupWaiters: new Set(), pendingPageDialogs: new Map(),
    activeDownloads: new Map(), userZoomFactors: new Map(), fitWidth: false,
    window: { isDestroyed: () => false, contentView: contentView([view]), destroy() {} },
    removeViewFn() { this.view = null; },
    updateViewBounds: bounds => operations.push(['bounds', { ...bounds }]), setTakeoverOverlayVisible() {},
    ensureScreenshotCoverReady: async () => {},
  });
  manager.display = new BrowserDisplayState('ses-a', state => manager.display.ack(state.instanceId, state.revision));
  await manager.display.registerConnection('tool', DEFAULT_BROWSER_CONNECTION_POLICY);
  let invoke;
  registerPresentation.call({ mainWindow: main, windowManagerMap: new Map([['ses-a', manager]]),
    getDisplayManager: BrowserIpcPrototype.getDisplayManager,
    innerBrowserIpcMain: { handle(_channel, handler) { invoke = handler; } } });
  return { manager, main, operations, invoke: payload => invoke({ sender: main.webContents,
    senderFrame: main.webContents.mainFrame }, payload) };
}

test('浏览器 IPC 按 sender 隔离会话，主窗口保留创建和跨会话调度', async () => {
  const handlers = new Map();
  const effects = [];
  const mainContents = { id: 100, mainFrame: {} };
  const managers = new Map(['a', 'b'].map((windowId, index) => [windowId, {
    windowId, display: { getState: () => ({ windowId }) },
    view: { webContents: { id: index + 101, mainFrame: {}, session: {
      async clearStorageData() { effects.push(['storage', windowId]); },
      async clearCache() { effects.push(['cache', windowId]); },
    } } },
    async enlargeWindow() { effects.push(['enlarge', windowId]); },
    syncTakeoverPresentation() { effects.push(['presentation', windowId]); },
    async startTakeover() { effects.push(['start', windowId]); },
    async suspendTakeover() { effects.push(['suspend', windowId]); },
    async endTakeover() { effects.push(['end', windowId]); },
    answerPageDialog(requestId, accepted) {
      if (requestId !== `dialog-${windowId}`) throw browserDisplayError('closed', '网页提示已关闭。');
      effects.push(['dialog', windowId, accepted]);
    },
    registerWebviewTarget(tabId, target) { effects.push(['target', windowId, tabId, target]); },
  }]));
  const owner = Object.assign(Object.create(BrowserIpcPrototype), {
    mainWindow: { webContents: mainContents }, windowManagerMap: managers,
    innerBrowserIpcMain: { handle(channel, handler) { handlers.set(channel, handler); },
      on(channel, handler) { handlers.set(channel, handler); } },
    createBrowser(windowId) {
      effects.push(['create', windowId]);
      return Object.assign(Object.create(WindowManager.prototype), { windowId, display: { getState: () => ({ windowId }) } });
    },
    async openUrl(windowId, url) { effects.push(['url', windowId, url]); },
    deleteView(windowId) { effects.push(['delete', windowId]); },
    noticeManualOver(windowId) { effects.push(['notice', windowId]); },
  });
  for (const manager of managers.values()) Object.setPrototypeOf(manager, WindowManager.prototype);
  owner.registerTargetIpc();
  owner.registerTakeoverIpc();
  const senderA = managers.get('a').view.webContents;
  const eventA = { sender: senderA, senderFrame: senderA.mainFrame };
  const mainEvent = { sender: mainContents, senderFrame: mainContents.mainFrame };
  const unknownSender = { id: 999, mainFrame: {} };
  const unknownEvent = { sender: unknownSender, senderFrame: unknownSender.mainFrame };
  const subframeEvent = { ...eventA, senderFrame: {} };
  const answer = handlers.get(browserChannels.INNER_BROWSER_PAGE_DIALOG_ANSWER_CHANNEL);
  for (const event of [mainEvent, unknownEvent, subframeEvent]) {
    assert.throws(() => answer(event, 'dialog-a', true), /无法回复/);
  }
  assert.throws(() => answer(eventA, 'dialog-b', true), /已关闭/);
  assert.throws(() => answer(eventA, 'dialog-a', 'true'), /无法回复/);
  answer(eventA, 'dialog-a', false);
  assert.deepEqual(effects, [['dialog', 'a', false]]);
  effects.length = 0;
  const commands = [
    { channel: browserChannels.INNER_BROWSER_OPEN_URL_CHANNEL, payload: windowId => ({ windowId, url: 'https://example.com/' }) },
    { channel: browserChannels.INNER_BROWSER_TOGGLE_ENLARGE_WINDOW_CHANNEL, payload: windowId => ({ windowId, windowStatus: 1 }) },
    { channel: browserChannels.INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL, payload: windowId => ({ windowId, visible: true }) },
    { channel: browserChannels.INNER_BROWSER_DELETE_VIEW_CHANNEL, payload: windowId => windowId },
    { channel: browserChannels.INNER_BROWSER_END_TAKEOVER_CHANNEL, payload: windowId => windowId },
  ];
  for (const { channel, payload } of commands) {
    const invoke = handlers.get(channel);
    for (const [event, windowId] of [[eventA, 'b'], [unknownEvent, 'a'], [subframeEvent, 'a']]) {
      await assert.rejects(async () => invoke(event, payload(windowId)), /无法操作/);
    }
    assert.deepEqual(effects, []);
    await invoke(eventA, payload('a'));
    assert.ok(effects.length > 0);
    assert.ok(effects.every(effect => effect[1] === 'a'));
    effects.length = 0;
    await invoke(mainEvent, payload('b'));
    assert.ok(effects.length > 0);
    assert.ok(effects.every(effect => effect[1] === 'b'));
    effects.length = 0;
  }
  const create = handlers.get(browserChannels.INNER_BROWSER_CREATE_CHANNEL);
  for (const event of [eventA, unknownEvent, { ...mainEvent, senderFrame: {} }]) {
    await assert.rejects(create(event, 'new'), /仅主窗口/);
  }
  assert.deepEqual(effects, []);
  await create(mainEvent, 'new');
  assert.deepEqual(effects, [['create', 'new']]);
  effects.length = 0;
  await create(mainEvent, 'b');
  assert.equal(owner.activeWindowId, 'b');
  assert.deepEqual(effects, []);
  await handlers.get(browserChannels.INNER_BROWSER_OPEN_URL_CHANNEL)(mainEvent,
    { windowId: 'new', url: 'https://example.com/' });
  assert.deepEqual(effects, [['url', 'new', 'https://example.com/']]);
  effects.length = 0;
  const clear = handlers.get(browserChannels.INNER_BROWSER_CLEAR_SESSION_CACHE_CHANNEL);
  for (const event of [mainEvent, unknownEvent, subframeEvent]) {
    await assert.rejects(clear(event), /无法清理/);
  }
  assert.deepEqual(effects, []);
  assert.equal(await clear(eventA, 'persist:custom-session-b'), true);
  assert.deepEqual(effects, [['storage', 'a'], ['cache', 'a']]);
  effects.length = 0;
  const sync = handlers.get(browserChannels.INNER_BROWSER_SYNC_TARGET_CHANNEL);
  const target = { id: 501, hostWebContents: senderA, session: senderA.session,
    isDestroyed: () => false, getType: () => 'webview' };
  guestContents.set(target.id, target);
  try {
    for (const [event, windowId] of [[eventA, 'b'], [unknownEvent, 'a'], [subframeEvent, 'a'], [mainEvent, 'a']]) {
      sync(event, { windowId, tabId: 1, webContentsId: target.id });
      sync(event, { windowId, tabId: 1, webContentsId: null });
    }
    target.session = managers.get('b').view.webContents.session;
    sync(eventA, { windowId: 'a', tabId: 1, webContentsId: target.id });
    target.session = senderA.session;
    target.hostWebContents = managers.get('b').view.webContents;
    sync(eventA, { windowId: 'a', tabId: 1, webContentsId: target.id });
    assert.deepEqual(effects, []);
    target.hostWebContents = senderA;
    sync(eventA, { windowId: 'a', tabId: 1, webContentsId: target.id });
    sync(eventA, { windowId: 'a', tabId: 1, webContentsId: null });
    assert.deepEqual(effects, [['target', 'a', 1, target], ['target', 'a', 1, null]]);
  } finally {
    guestContents.delete(target.id);
  }
  effects.length = 0;
  managers.delete('a');
  await assert.rejects(clear(eventA), /无法清理/);
  assert.deepEqual(effects, []);
});

test('清缓存桥不发送分区或窗口参数', async () => {
  const calls = [];
  const api = createBrowserApi({ ipcRenderer: new EventEmitter(), invoke: async (...args) => { calls.push(args); return true; } });
  assert.equal(await api.clearSessionCache(), true);
  assert.deepEqual(calls, [[browserChannels.INNER_BROWSER_CLEAR_SESSION_CACHE_CHANNEL]]);
});

function startupFixture() {
  const commands = [];
  const manager = Object.assign(Object.create(WindowManager.prototype), {
    startupReady:false, startupWaiters:new Set(), uiStartupPending:true,
    display:new BrowserDisplayState('startup',()=>{}), view:null, window:null,
    activeDownloads:new Map(), webviewContentsMap:new Map(), pendingPageDialogs:new Map(), removeViewFn() {},
    requestTabCommand:async command=>{commands.push(command);return command.snapshot.revision;},
  });
  const snapshot = {revision:1,initialTabId:1,activeTabId:1,settingsOpen:false,addressSelection:null,
    tabs:[{tab:{id:1,url:'https://example.com',title:'example',isLoading:true},draft:'未提交',pendingUrl:'https://example.com',navigationRevision:1}]};
  return {manager,commands,snapshot};
}

test('启动交接等待受信任外壳就绪，确认的是状态提交而非网页加载', async () => {
  const f = startupFixture();
  const preparing = f.manager.applyStartup({snapshot:f.snapshot,commit:false});
  assert.equal(f.commands.length,0);
  f.manager.markStartupReady();
  await preparing;
  assert.equal(f.commands.length,1);
  assert.equal(f.commands[0].type,'startup-apply');
  assert.equal(f.commands[0].replace,true);
  assert.equal(f.commands[0].snapshot.tabs[0].draft,'未提交');
  assert.equal(f.manager.startupWaiters.size,0);
});

test('关闭浏览器取消启动等待，迟到的就绪通知不能执行导航', async () => {
  const f = startupFixture();
  const preparing = f.manager.applyStartup({snapshot:f.snapshot,commit:false});
  const rejected = assert.rejects(preparing,/浏览器已关闭/);
  f.manager.destroyView();
  await rejected;
  f.manager.markStartupReady();
  assert.equal(f.commands.length,0);
  assert.equal(f.manager.startupWaiters.size,0);
});

test('拒绝无效启动快照、重复标签及不存在的活动标签', async () => {
  const f = startupFixture();
  f.manager.startupReady=true;
  for(const snapshot of [
    {...f.snapshot,revision:-1}, {...f.snapshot,activeTabId:999}, {...f.snapshot,tabs:[]},
    {...f.snapshot,tabs:[...f.snapshot.tabs,...f.snapshot.tabs]},
    {...f.snapshot,tabs:[{...f.snapshot.tabs[0],pendingUrl:{}}]},
    {...f.snapshot,addressSelection:{tabId:1,start:8,end:2}},
  ]) await assert.rejects(f.manager.applyStartup({snapshot,commit:true}),/无效/);
  assert.equal(f.commands.length,0);
});

test('旧接管通知接口只转发真实状态，不在无连接或接管中强制显示', async () => {
  const f = await presentationFixture();
  f.manager.windowId = 'ses-a';
  const messages = [];
  f.main.webContents.send = (...args) => messages.push(args);
  const start = appSource.indexOf('    noticeManual(viewId)');
  const end = appSource.indexOf('    //发生中间过程消息', start);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const noticeManual = runInNewContext(`({ ${appSource.slice(start, end)} }).noticeManual`, { log: { info() {} } });
  const app = { mainWindow: f.main, resolveTargetWindowId: () => 'ses-a', windowManagerMap: new Map([['ses-a', f.manager]]) };
  assert.equal(noticeManual.call(app, 'ses-a').takeoverButtonVisible, true);
  await f.manager.display.beginManual(async () => {});
  assert.equal(noticeManual.call(app, 'ses-a').takeoverButtonVisible, false);
  f.manager.display.unregisterConnection('tool');
  await f.manager.display.endManual();
  assert.equal(noticeManual.call(app, 'ses-a').takeoverButtonVisible, false);
  assert.deepEqual(messages, [true, false, false].map(visible => ['manual', 'ses-a', visible]));
});

test('先加载视图，后台宿主按需创建、复用，销毁后不得重建', async () => {
  const loaded = [];
  const closed = [];
  class Manager extends WindowManager {
    constructor(id, bounds, onClosed) { super(id, bounds, undefined, onClosed); }
    createView(url) { loaded.push(url); }
  }
  const manager = new Manager('ses-a', { width: 800, height: 600 }, value => closed.push(value));
  assert.deepEqual(loaded, ['about:blank']);
  assert.equal(manager.window, null);
  const f = await presentationFixture();
  manager.view = f.manager.view;
  manager.updateViewBounds = f.manager.updateViewBounds;
  await manager.suspendTakeover(f.main);
  const host = manager.window;
  assert.ok(host);
  assert.deepEqual(host.contentView.children, [manager.view]);
  await manager.suspendTakeover(f.main);
  assert.equal(manager.window, host);
  assert.equal(host.contentView.children.length, 1);
  host.emit('closed');
  host.emit('closed');
  assert.deepEqual(closed, [manager]);
  host.isDestroyed = () => true;
  assert.throws(() => manager.ensureHiddenHost(), { code: 'inner_browser_closed' });
  manager.window = null;
  manager.display.dispose();
  assert.throws(() => manager.ensureHiddenHost(), { code: 'inner_browser_closed' });
});

test('首次挂载、遮挡和结束接管都不依赖后台宿主', async () => {
  const f = await presentationFixture();
  f.manager.window = null;
  const bounds = { x: 0, y: 0, width: 400, height: 300 };
  await f.manager.attachToMainWindow(f.main, bounds);
  f.manager.syncTakeoverPresentation(f.main, false, bounds);
  await f.manager.endTakeover(f.main);
  assert.equal(f.manager.window, null);
  assert.deepEqual(f.main.contentView.children, [f.manager.view]);
  assert.equal(f.manager.takeoverActive, false);
});

test('重新挂载不等待隐藏外壳或网页绘制，恢复区域后仍先隐藏再显示', async () => {
  const f = await presentationFixture();
  const bounds = { x: 150, y: 49, width: 400, height: 300 };
  f.manager.view.webContents.executeJavaScript = () => assert.fail('挂载不能等待隐藏外壳绘制');
  f.manager.getActiveTabId = () => assert.fail('挂载不需要查询活动标签');
  const guest = { isDestroyed: () => false,
    getBackgroundThrottling: () => assert.fail('挂载不需要读取网页节流设置'),
    setBackgroundThrottling: () => assert.fail('挂载不能修改网页节流设置'),
    executeJavaScript: () => assert.fail('挂载不能等待隐藏网页绘制') };
  guestContents.set(11, guest);
  f.manager.webviewContentsMap.set(11, 101);
  try {
    await f.manager.attachToMainWindow(f.main, bounds);
    assert.deepEqual(f.operations, [
      ['bounds', { ...bounds, x: 0, y: 0 }], ['visible', false], 'detach', ['bounds', bounds], 'attach',
    ]);
    assert.deepEqual(f.main.contentView.children, [f.manager.view]);
    assert.deepEqual(f.manager.window.contentView.children, []);
    f.manager.syncTakeoverPresentation(f.main, true, bounds);
    assert.deepEqual(f.operations.slice(-3), ['attach', ['bounds', bounds], ['visible', true]]);
  } finally {
    guestContents.delete(11);
  }
});

test('关闭浏览器后不能重新挂载已销毁视图', async () => {
  const f = await presentationFixture();
  f.manager.destroyView();
  const effects = f.operations.length;
  await assert.rejects(f.manager.attachToMainWindow(f.main, { x: 0, y: 0, width: 400, height: 300 }), /WebContentsView 不存在/);
  assert.equal(f.main.contentView.children.length, 0);
  assert.equal(f.operations.length, effects, '关闭后不能再设置区域或挂载');
});

test('迁移前主窗口已销毁时，保留后台宿主且不挂载视图', async () => {
  const f = await presentationFixture();
  f.main.isDestroyed = () => true;
  await assert.rejects(f.manager.attachToMainWindow(f.main, { x: 0, y: 0, width: 400, height: 300 }), { code: 'inner_browser_closed' });
  assert.equal(f.main.contentView.children.length, 0);
  assert.deepEqual(f.manager.window.contentView.children, [f.manager.view]);
  assert.deepEqual(f.operations, [['bounds', { x: 0, y: 0, width: 400, height: 300 }]]);
});

test('无后台宿主时，视图销毁释放下载监听', async () => {
  const f = await presentationFixture();
  f.manager.window = null;
  f.manager.activeDownloads = new Map();
  f.manager.view.webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const session = new EventEmitter();
  f.manager.interceptDownloads(session);
  assert.equal(session.listenerCount('will-download'), 1);
  f.manager.view.webContents.emit('destroyed');
  assert.equal(session.listenerCount('will-download'), 0);
});

test('导航提交时纠正站点缓存缩放，不等页面全部加载完成', async () => {
  const f = await presentationFixture();
  let cleared = 0;
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getURL: () => 'https://example.com/',
    getZoomFactor: () => zoom,
    setZoomFactor: value => { zoom = value; },
    enableDeviceEmulation: () => assert.fail('正常模式不能启用移动视口模拟'),
    disableDeviceEmulation: () => { cleared++; },
  });
  let zoom = 1;
  f.manager.fitWidth = false;
  f.manager.view.getBounds = () => ({ width: 400, height: 300 });
  f.manager.configureGuestZoom(f.manager.view, contents);
  zoom = 0.5;
  contents.emit('did-navigate');
  assert.equal(zoom, 1);
  assert.equal(cleared, 2);
  contents.emit('did-finish-load');
  assert.equal(cleared, 3);
  contents.isDestroyed = () => true;
  contents.emit('did-navigate');
  contents.emit('did-finish-load');
  assert.equal(cleared, 3, '销毁后的文档不再设置视口');
});

test('正常模式清除移动视口模拟，仅适应宽度使用整体缩放', async () => {
  const f = await presentationFixture();
  let zoom = 1;
  let url = '';
  let emulated = true;
  f.manager.view.getBounds = () => ({ width: 400, height: 300 });
  const contents = {
    getURL: () => url,
    getZoomFactor: () => zoom,
    setZoomFactor: value => { zoom = value; },
    enableDeviceEmulation: () => assert.fail('不能使用移动视口模拟整页压缩'),
    disableDeviceEmulation: () => { emulated = false; },
  };
  f.manager.applyGuestZoom(contents, 400);
  assert.equal(emulated, true, '首次文档创建前不调用原生视口接口');
  assert.equal(zoom, 1);
  url = 'about:blank';
  f.manager.applyGuestZoom(contents, 400);
  assert.equal(emulated, false, '清除旧移动视口及其自动压缩');
  assert.equal(zoom, 1);
  f.manager.setFitWidth(true);
  f.manager.applyGuestZoom(contents, 400);
  assert.equal(emulated, false);
  assert.equal(zoom, 0.5);
  f.manager.setFitWidth(false);
  f.manager.applyGuestZoom(contents, 300);
  assert.equal(emulated, false);
  assert.equal(zoom, 1);
});

test('恢复缩放清除视口覆盖后再挂载，其他显示更新不清理视口', async () => {
  const start = appSource.indexOf('    registerDisplayIpc() {');
  const end = appSource.indexOf('    /** 注册下载', start);
  const register = runInNewContext(`({ ${appSource.slice(start, end)} }).registerDisplayIpc`, {
    ...browserChannels, browserDisplayError, log: { error() {} },
  });
  for (const [previous, next] of [[true, false], [false, false], [true, true]]) {
    const f = await presentationFixture();
    const operations = [];
    f.manager.fitWidth = previous;
    f.manager.clearDeviceMetrics = async () => {
      await new Promise(resolve => setImmediate(resolve));
      operations.push('clear');
    };
    f.manager.attachToMainWindow = async () => { operations.push('attach'); };
    const handlers = new Map();
    register.call({ mainWindow: f.main, windowManagerMap: new Map([['ses-a', f.manager]]),
      presentationOperation: Promise.resolve(), findWindowManagerBySenderId: () => f.manager,
      innerBrowserIpcMain: { handle(channel, handler) { handlers.set(channel, handler); } } });
    await handlers.get(browserChannels.INNER_BROWSER_SYNC_PRESENTATION_CHANNEL)(
      { sender: f.main.webContents }, {
        windowId: 'ses-a', instanceId: f.manager.display.instanceId,
        bindingId: 'restore', visible: true, release: false, fitWidth: next,
        bounds: { x: 0, y: 0, width: 400, height: 300 },
      });
    assert.deepEqual(operations, previous && !next ? ['clear', 'attach'] : ['attach']);
    assert.equal(f.manager.fitWidth, next);
  }
});

test('重新挂载期间，输入确认不能提前显示旧画面', async () => {
  const f = await presentationFixture();
  let beginAttach;
  let finishAttach;
  const started = new Promise(resolve => { beginAttach = resolve; });
  const ready = new Promise(resolve => { finishAttach = resolve; });
  const attach = f.manager.attachToMainWindow.bind(f.manager);
  f.manager.attachToMainWindow = async (...args) => { beginAttach(); await ready; await attach(...args); };
  const handlers = new Map();
  const start = appSource.indexOf('    registerDisplayIpc() {');
  const end = appSource.indexOf('    /** 注册下载', start);
  const register = runInNewContext(`({ ${appSource.slice(start, end)} }).registerDisplayIpc`, {
    ...browserChannels, browserDisplayError, log: { error() {} },
  });
  const host = { mainWindow: f.main, windowManagerMap: new Map([['ses-a', f.manager]]),
    presentationOperation: Promise.resolve(), findWindowManagerBySenderId: () => f.manager,
    innerBrowserIpcMain: { handle(channel, handler) { handlers.set(channel, handler); } } };
  register.call(host);
  const state = f.manager.display.getState();
  const syncing = handlers.get(browserChannels.INNER_BROWSER_SYNC_PRESENTATION_CHANNEL)(
    { sender: f.main.webContents }, { windowId: 'ses-a', instanceId: state.instanceId,
      bindingId: 'reopen', visible: true, release: false, fitWidth: false,
      bounds: { x: 0, y: 0, width: 400, height: 300 } });
  await started;
  handlers.get(browserChannels.INNER_BROWSER_ACK_INTERACTION_CHANNEL)(
    { sender: { id: 1 } }, { instanceId: state.instanceId, revision: state.revision });
  assert.equal(host.presentationOwner.visible, false);
  assert.equal(f.operations.some(operation => Array.isArray(operation) && operation[0] === 'visible' && operation[1]), false);
  finishAttach();
  await syncing;
  assert.equal(host.presentationOwner.visible, true);
  assert.deepEqual(f.operations.at(-1), ['visible', true]);
});

test('页面 ACK 不等待宿主创建，排队挂载优先于后台迁移', async () => {
  const start = appSource.indexOf('    registerDisplayIpc() {');
  const end = appSource.indexOf('    /** 注册下载', start);
  const register = runInNewContext(`({ ${appSource.slice(start, end)} }).registerDisplayIpc`, {
    ...browserChannels, browserDisplayError, log: { error() {} },
  });
  for (const outcome of ['visible', 'background', 'disposed', 'destroyed']) {
    const f = await presentationFixture();
    let moves = 0;
    f.manager.moveToHiddenHost = () => { moves += 1; };
    /** @type {() => void} */
    let finish = () => assert.fail('尚未开始同步');
    const queued = new Promise(resolve => { finish = () => resolve(undefined); });
    const handlers = new Map();
    register.call({ mainWindow: f.main, presentationOperation: queued,
      findWindowManagerBySenderId: () => f.manager,
      innerBrowserIpcMain: { handle(channel, handler) { handlers.set(channel, handler); } },
    });
    const state = f.manager.display.getState();
    const response = handlers.get(browserChannels.INNER_BROWSER_ACK_INTERACTION_CHANNEL)(
      { sender: { id: 1 } }, { instanceId: state.instanceId, revision: state.revision });
    assert.equal(response.ok, true);
    assert.equal(moves, 0);
    if (outcome === 'visible') f.main.contentView.addChildView(f.manager.view);
    if (outcome === 'disposed') f.manager.display.dispose();
    if (outcome === 'destroyed') f.manager.view.webContents.isDestroyed = () => true;
    finish();
    await queued;
    assert.equal(moves, outcome === 'background' ? 1 : 0);
  }
});

test('过程消息同时推送主窗口与原生视图，销毁后不发送到视图', async () => {
  const f = await presentationFixture();
  const mainMessages = [];
  const nativeMessages = [];
  f.manager.windowId = 'ses-a';
  f.main.webContents.send = (...args) => mainMessages.push(args);
  f.manager.view.webContents.send = (...args) => nativeMessages.push(args);
  f.manager.sendMessage('正在查询', f.main);
  f.manager.view.webContents.isDestroyed = () => true;
  f.manager.sendMessage('正在整理', f.main);
  assert.deepEqual(nativeMessages, [[browserChannels.INNER_BROWSER_THINKING_MESSAGE_CHANNEL, 'ses-a', '正在查询']]);
  assert.equal(mainMessages.length, 2);
});

test('移除模式和媒体源接口，过程消息订阅仍可释放', () => {
  const ipcRenderer = new EventEmitter();
  const api = createBrowserApi({ ipcRenderer, invoke() {} });
  assert.equal('setDisplayMode' in api, false);
  assert.equal('getBrowserMediaSourceId' in api, false);
  const messages = [];
  const unsubscribe = api.onThinkingMessage((...args) => messages.push(args));
  const channel = browserChannels.INNER_BROWSER_THINKING_MESSAGE_CHANNEL;
  ipcRenderer.emit(channel, {}, 'ses-a', '正在查询');
  unsubscribe();
  ipcRenderer.emit(channel, {}, 'ses-a', '不再接收');
  assert.deepEqual(messages, [['ses-a', '正在查询']]);
  assert.equal(ipcRenderer.listenerCount(channel), 0);
});

test('显隐标记通过原有通道传递，旧调用仍执行宿主迁移', async () => {
  const calls = [];
  const api = createBrowserApi({ ipcRenderer: new EventEmitter(), invoke: async (...args) => { calls.push(args); } });
  await api.toggleBaseWindow('ses-a', false);
  await api.toggleBaseWindow('ses-a', false, undefined, true);
  assert.deepEqual(calls.map(call => call[1].presentationOnly), [false, true]);
  assert.ok(calls.every(call => call[0] === INNER_BROWSER_TOGGLE_BASE_WINDOW_CHANNEL));
});

test('挂载先隐藏；临时隐藏与尺寸恢复不改变接管、宿主或自动化代次', async () => {
  const f = await presentationFixture();
  const bounds = { x: 800, y: 100, width: 400, height: 300 };
  await f.invoke({ windowId: 'ses-a', visible: true, bounds });
  assert.ok(f.operations.findIndex(op => Array.isArray(op) && op[0] === 'visible' && !op[1]) < f.operations.indexOf('attach'));
  const epoch = f.manager.automationEpoch;
  f.operations.length = 0;
  await f.invoke({ windowId: 'ses-a', visible: false, presentationOnly: true });
  await f.invoke({ windowId: 'ses-a', visible: true, bounds, presentationOnly: true });
  assert.deepEqual(f.operations, [['visible', false], ['bounds', bounds], ['visible', true]]);
  assert.equal(f.manager.takeoverActive, true);
  assert.equal(f.manager.automationEpoch, epoch);
  assert.deepEqual(f.main.contentView.children, [f.manager.view]);
});

test('切走或结束后迟到的显示请求无效，后台页面继续渲染', async () => {
  const f = await presentationFixture();
  const bounds = { x: 0, y: 0, width: 400, height: 300 };
  await f.invoke({ windowId: 'ses-a', visible: true, bounds });
  await f.invoke({ windowId: 'ses-a', visible: false, presentationOnly: true });
  await f.invoke({ windowId: 'ses-a', visible: false });
  assert.deepEqual(f.operations.at(-1), ['visible', true]);
  f.operations.length = 0;
  await f.invoke({ windowId: 'ses-a', visible: true, bounds, presentationOnly: true });
  assert.deepEqual(f.operations, []);
  await f.manager.endTakeover(f.main);
  f.operations.length = 0;
  await f.invoke({ windowId: 'ses-a', visible: true, bounds, presentationOnly: true });
  assert.deepEqual(f.operations, []);
  assert.equal(f.manager.takeoverActive, false);
});

/** 仅允许外部调用窗口方法；方法内部仍以真实对象为 this 使用普通属性。
 * @param manager 需要验证职责边界的真实窗口对象。
 */
function windowOperationsOnly(manager) {
  return new Proxy(manager, {
    get(target, name) {
      const value = Reflect.get(target, name);
      assert.equal(typeof value, 'function', `外部不应读取窗口属性 ${String(name)}`);
      return value.bind(target);
    },
  });
}

/** 装配真实展示 IPC，并让上层只能通过方法访问窗口。
 * 无入参。
 */
async function displayBoundaryFixture() {
  const f = await presentationFixture();
  const handlers = new Map();
  const owner = Object.assign(Object.create(BrowserIpcPrototype), {
    mainWindow: f.main, windowManagerMap: new Map([['ses-a', windowOperationsOnly(f.manager)]]),
    presentationOperation: Promise.resolve(), presentationOwner: null,
    innerBrowserIpcMain: { handle(channel, handler) { handlers.set(channel, handler); } },
  });
  owner.registerDisplayIpc();
  return { ...f, owner,
    sync: request => handlers.get(browserChannels.INNER_BROWSER_SYNC_PRESENTATION_CHANNEL)(
      { sender: f.main.webContents }, {
        windowId: 'ses-a', instanceId: f.manager.display.instanceId,
        bindingId: 'boundary', visible: true, release: false,
        bounds: { x: 0, y: 0, width: 400, height: 300 }, ...request,
      }),
  };
}

test('展示交接仅调用窗口操作，预备不显示，提交后导航，释放绑定后不再复活', async () => {
  for (const inputBlocked of [false, true]) {
    const f = await displayBoundaryFixture();
    const effects = [];
    f.manager.display.phase = inputBlocked ? 'automation' : 'manual';
    f.manager.beginUiStartup();
    f.manager.applyStartup = async startup => effects.push(['apply', startup.snapshot.revision]);
    f.manager.attachToMainWindow = async () => effects.push('attach');
    f.manager.syncTakeoverPresentation = () => effects.push('show');
    f.manager.suspendTakeover = async () => effects.push('suspend');
    f.manager.view.webContents.focus = () => effects.push('focus');
    f.manager.requestTabCommand = async command => effects.push(command.type);
    const snapshot = { revision: 7, addressSelection: { tabId: 1, start: 0, end: 2 } };
    assert.equal((await f.sync({ startup: { commit: false, snapshot } })).presented, false);
    assert.deepEqual(effects, [['apply', 7]]);
    assert.equal(f.owner.presentationOwner, null);
    assert.equal(f.manager.uiStartupPending, true);
    assert.equal((await f.sync({ startup: { commit: true, snapshot } })).presented, true);
    assert.deepEqual(effects, [
      ['apply', 7], ['apply', 7], 'attach', 'show', ...(!inputBlocked ? ['focus'] : []), 'startup-start',
    ]);
    assert.equal(f.manager.uiStartupPending, false);
    assert.equal(f.owner.presentationOwner.visible, true);
    await f.sync({ release: true });
    assert.equal(effects.at(-1), 'suspend');
    assert.equal(f.owner.presentationOwner, null);
    const previousEffects = effects.length;
    await f.sync({});
    await f.sync({ instanceId: 'old-instance', bindingId: 'late' });
    assert.equal(effects.length, previousEffects);
  }
});

test('展示失败保留错误但不阻断后续排队请求，未提交的释放仍回到后台', async () => {
  const f = await displayBoundaryFixture();
  let attempts = 0;
  f.manager.attachToMainWindow = async () => {
    if (++attempts === 1) throw new Error('原生挂载失败');
  };
  f.manager.syncTakeoverPresentation = () => {};
  const failed = f.sync({});
  const next = f.sync({});
  await assert.rejects(failed, /原生挂载失败/);
  assert.equal((await next).presented, true);
  assert.equal(attempts, 2);
  assert.equal(f.owner.presentationOwner.visible, true);

  const pending = await displayBoundaryFixture();
  let suspended = 0;
  pending.manager.beginUiStartup();
  pending.manager.suspendTakeover = async () => { suspended += 1; };
  await pending.sync({ release: true });
  assert.equal(suspended, 1);
  assert.equal(pending.manager.uiStartupPending, false);
  assert.equal(pending.owner.presentationOwner, null);
});

test('关闭等待输入确认的实例后，同会话新实例继续展示，迟到确认不得挂回旧视图', async () => {
  const f = await displayBoundaryFixture();
  f.manager.display.revision += 1;
  const oldState = f.manager.display.getState();
  const oldView = f.manager.view;
  const old = f.sync({});
  const rejected = assert.rejects(old, { code: 'inner_browser_closed' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.manager.display.ackWaiters.size, 1);
  f.owner.deleteView('ses-a');
  // 新实例仍走同一展示队列，不能通过重置队列绕过旧请求。
  const next = await presentationFixture();
  const newView = next.manager.view;
  f.owner.windowManagerMap.set('ses-a', windowOperationsOnly(next.manager));
  const showing = f.sync({ instanceId: next.manager.display.instanceId });
  await rejected;
  assert.equal((await showing).presented, true);
  assert.deepEqual(f.main.contentView.children, [newView]);
  // 新视图挂载后再确认旧输入状态，验证迟到确认不会把旧视图挂回来。
  f.manager.display.ack(oldState.instanceId, oldState.revision);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.main.contentView.children, [newView]);
  assert.equal(f.main.contentView.children.includes(oldView), false);
});

test('目标查询保留跨会话歧义拒绝规则，旧诊断入口仍返回实时映射', () => {
  const manager = Object.assign(Object.create(WindowManager.prototype), {
    webviewContentsMap: new Map([[41, 101], [42, 102]]),
  });
  const owner = Object.assign(Object.create(BrowserIpcPrototype), {
    windowManagerMap: new Map([['a', windowOperationsOnly(manager)]]),
  });
  assert.equal(owner.getTargetByTabId(101).contentsId, 41);
  assert.equal(owner.getTargetByTabId(999), null);
  const other = Object.assign(Object.create(WindowManager.prototype), {
    webviewContentsMap: new Map([[43, 101]]),
  });
  owner.windowManagerMap.set('b', windowOperationsOnly(other));
  assert.equal(owner.getTargetByTabId(101), null);
  const mapping = manager.getWebviewContentsMap();
  assert.equal(mapping, manager.webviewContentsMap);
  manager.webviewContentsMap.set(44, 103);
  assert.equal(mapping.get(44), 103);
  assert.deepEqual([...manager.findTabTargets(101)], [41]);
  const ids = manager.listTargetTabIds();
  ids.length = 0;
  assert.deepEqual([...manager.listTargetTabIds()], [101, 102, 103]);
});

test('关闭回调不能删除同会话新实例，卸载失败仍清理当前窗口和注册关系', () => {
  const effects = [];
  const view = {};
  const manager = Object.assign(Object.create(WindowManager.prototype), {
    view, destroyView() { effects.push('destroy'); },
  });
  const operations = windowOperationsOnly(manager);
  const owner = Object.assign(Object.create(BrowserIpcPrototype), {
    windowManagerMap: new Map([['a', operations]]), activeWindowId: 'a',
    presentationOwner: { manager: operations },
    mainWindow: { isDestroyed: () => false, contentView: { children: [view],
      removeChildView() { effects.push('detach'); throw new Error('父视图已关闭'); },
    } },
  });
  assert.equal(owner.deleteView('a', {}), false);
  assert.deepEqual(effects, []);
  assert.equal(owner.windowManagerMap.size, 1);
  assert.equal(owner.deleteView('a', operations), true);
  assert.deepEqual(effects, ['detach', 'destroy']);
  assert.equal(owner.windowManagerMap.size, 0);
  assert.equal(owner.activeWindowId, null);
  assert.equal(owner.presentationOwner, null);
});

test('目标订阅固定原外壳，视图引用变化后仍检查并清理原事件源', () => {
  let originalDestroyed = false;
  const original = Object.assign(new EventEmitter(), { isDestroyed: () => originalDestroyed });
  const replacement = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const manager = Object.assign(Object.create(WindowManager.prototype), { view: { webContents: original } });
  const events = [];
  const subscription = manager.watchTargets(id => events.push(['created', id]), id => events.push(['destroyed', id]));
  manager.view = { webContents: replacement };
  original.emit(browserChannels.TARGET_CREATED_EVENT, 101);
  original.emit(browserChannels.TARGET_DESTROYED_EVENT, 101);
  assert.deepEqual(events, [['created', 101], ['destroyed', 101]]);
  assert.equal(subscription.isClosed(), false);
  originalDestroyed = true;
  assert.equal(subscription.isClosed(), true);
  subscription.stop(true);
  assert.equal(original.listenerCount(browserChannels.TARGET_CREATED_EVENT), 1);
  subscription.stop();
  assert.equal(original.listenerCount(browserChannels.TARGET_CREATED_EVENT), 0);
  assert.equal(original.listenerCount(browserChannels.TARGET_DESTROYED_EVENT), 0);
  assert.equal(replacement.eventNames().length, 0);
});

test('文件回填只由窗口校验登记与宿主，取消仍发给原节点，失败不伪装成功', async () => {
  const calls = [];
  const sender = { id: 501 };
  const guest = { id: 502, isDestroyed: () => false, getType: () => 'webview', hostWebContents: sender,
    debugger: { async sendCommand(method, params) {
      calls.push([method, params]);
      return method === 'DOM.resolveNode' ? { object: { objectId: 'input-1' } } : {};
    } },
  };
  guestContents.set(502, guest);
  const manager = Object.assign(Object.create(WindowManager.prototype), {
    view: { webContents: sender }, webviewContentsMap: new Map([[502, 101]]),
  });
  const handlers = new Map();
  const owner = Object.assign(Object.create(BrowserIpcPrototype), {
    windowManagerMap: new Map([['a', windowOperationsOnly(manager)]]),
    innerBrowserIpcMain: { handle(channel, handler) { handlers.set(channel, handler); } },
  });
  owner.registerFileChooserIpc();
  const invoke = request => handlers.get(browserChannels.INNER_BROWSER_FILE_CHOOSER_CHANNEL)({ sender }, request);
  const request = { action: 'select', webContentsId: 502, backendNodeId: 44,
    paths: [fileURLToPath(import.meta.url)] };
  assert.equal((await invoke(request)).ok, true);
  assert.equal(calls[0][0], 'DOM.setFileInputFiles');
  assert.equal(calls[0][1].backendNodeId, 44);
  assert.equal((await invoke({ ...request, action: 'cancel' })).ok, true);
  assert.deepEqual(calls.map(([method]) => method), [
    'DOM.setFileInputFiles', 'DOM.resolveNode', 'Runtime.callFunctionOn',
  ]);
  assert.equal(calls.at(-1)[1].objectId, 'input-1');
  const count = calls.length;
  for (const invalid of [
    { ...request, backendNodeId: 1.5 }, { ...request, paths: ['relative-path'] },
    { ...request, webContentsId: 503 },
  ]) assert.equal((await invoke(invalid)).ok, false);
  guest.hostWebContents = { id: 999 };
  assert.equal((await invoke(request)).ok, false);
  guest.hostWebContents = sender;
  manager.webviewContentsMap.clear();
  assert.equal((await invoke(request)).ok, false);
  assert.equal(calls.length, count);
  manager.webviewContentsMap.set(502, 101);
  guest.debugger.sendCommand = async () => { throw new Error('节点已失效'); };
  assert.equal((await invoke(request)).error, '节点已失效');
  guestContents.delete(502);
});

test('显隐入口拒绝无效矩形和标记，隐藏请求不要求矩形', async () => {
  const f = await presentationFixture();
  const bounds = { x: 0, y: 0, width: 400, height: 300 };
  for (const payload of [
    { visible: true, presentationOnly: true },
    { visible: 'true' }, { visible: false, presentationOnly: 'true' },
    ...[0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2.5].map(width => ({ visible: true, bounds: { ...bounds, width } })),
  ]) await assert.rejects(f.invoke({ windowId: 'ses-a', ...payload }), /无效/);
  await f.invoke({ windowId: 'ses-a', visible: false, presentationOnly: true });
  assert.deepEqual(f.operations, []);
});

test("file chooser notifications preserve the request and unsubscribe cleanly", () => {
  const ipcRenderer = new EventEmitter();
  const api = createBrowserApi({ ipcRenderer, invoke: () => assert.fail("Notifications must not navigate") });
  const requests = [];
  const request = { requestId: "chooser-1", multiple: true };
  const unsubscribe = api.onFileChooserOpened((value) => requests.push(value));
  ipcRenderer.emit(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL, {}, request);
  unsubscribe();
  ipcRenderer.emit(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL, {}, { requestId: "chooser-2" });
  assert.deepEqual(requests, [request]);
  assert.equal(ipcRenderer.listenerCount(INNER_BROWSER_FILE_CHOOSER_OPENED_CHANNEL), 0);
});

test("URL requests retain their owning session", async () => {
  const calls = [];
  const api = createBrowserApi({ ipcRenderer: new EventEmitter(), invoke: async (...args) => { calls.push(args); return { ok: true }; } });
  assert.deepEqual(await api.openUrl("ses_background", "https://example.com/"), { ok: true });
  assert.deepEqual(calls, [[INNER_BROWSER_OPEN_URL_CHANNEL, { windowId: "ses_background", url: "https://example.com/" }]]);
});
