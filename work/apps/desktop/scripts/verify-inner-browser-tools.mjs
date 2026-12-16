// Run with Electron, not Node: pnpm --filter @mobilework/desktop exec electron scripts/verify-inner-browser-tools.mjs
// Uses real Chromium guest webviews and local fixture pages; no account or external site is accessed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, nativeImage } from "electron";
import { BrowserWindowManager } from "../electron/browser/app.mjs";
import { InnerBrowserSso } from "../electron/browser/sso.mjs";
import { CDPProxy } from "../electron/browser/cdp-proxy.mjs";
import { WebSocket } from "ws";
import { BrowserDisplayState } from "../electron/browser/display-state.mjs";

const directory = mkdtempSync(join(tmpdir(), "lingxi-native-tools-"));
app.setPath("userData", join(directory, "user-data"));
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.on("window-all-closed", () => {}); // Exit explicitly after assertions and fixture cleanup.
const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><title>Lingxi tools fixture</title>
        <style>body{font:20px sans-serif;padding:24px}textarea{width:400px;height:90px}button{padding:18px}</style>
        <label for="note">测试输入</label><textarea id="note">old value</textarea>
        <label for="rich">富文本</label><div id="rich" role="textbox" aria-label="富文本" contenteditable="true">old rich</div>
        <div style="height:1400px"></div>
        <button onclick="document.getElementById('result').textContent='clicked'">测试点击</button>
        <div id="result">not clicked</div>`);
});
const windows = [];
const cdpProxies = [];
let portBlocker = null;
const steps = [];
let exitCode = 0;
const watchdog = setTimeout(() => { console.error("Native browser verification exceeded 60 seconds"); app.exit(1); }, 60_000);
console.log("Starting native Lingxi tool verification");
async function verify() {
try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    async function guestWindow(count = 1) {
        const window = new BrowserWindow({ show: false, width: 1000, height: 800,
            webPreferences: { webviewTag: true, nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
        windows.push(window);
        let timer;
        let onContents;
        const guests = [];
        const ready = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Guest webview did not load")), 15_000);
            onContents = (_event, contents) => {
                if (contents.getType() !== "webview") return;
                contents.once("did-finish-load", () => {
                    guests.push(contents);
                    if (guests.length === count) resolve();
                });
            };
            app.on("web-contents-created", onContents);
        });
        try {
            await window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
                Array.from({ length: count }, (_, index) => `<webview src="${origin}/?tab=${index}" style="position:absolute;inset:0;width:100%;height:100%"></webview>`).join("")));
            await ready;
            for (const contents of guests) assert.equal(contents.hostWebContents.id, window.webContents.id);
            return { contents: guests[0], guests, window };
        } finally {
            clearTimeout(timer);
            app.removeListener("web-contents-created", onContents);
        }
    }
    const first = await guestWindow(2);
    const second = await guestWindow();
    const managers = new Map([
        ["ses_a", { view: { webContents: first.window.webContents }, layoutRevision: 0, activeTabId: 101,
            getWebviewContentsMap: () => new Map([[first.contents.id, 101], [first.guests[1].id, 102]]),
            async getActiveTabId() { return this.activeTabId; }, waitForWebviewTarget: async () => true }],
        ["ses_b", { view: { webContents: second.window.webContents }, layoutRevision: 0,
            getWebviewContentsMap: () => new Map([[second.contents.id, 201]]), getActiveTabId: async () => 201,
            waitForWebviewTarget: async () => true }],
    ]);
    for (const [id, manager] of managers) {
        manager.display = new BrowserDisplayState(id, state => manager.display.ack(state.instanceId, state.revision));
    }
    managers.get("ses_a").display.phase = 'manual';
    const browserManager = new BrowserWindowManager();
    browserManager.windowManagerMap = managers;
    // 列表地址保持无 ticket；generate 响应单独模拟只供主进程导航的完整地址。
    const pageUrl = `${origin}/?system=office`;
    const ticketUrl = `${origin}/?ticket=fixture-ticket-secret`;
    const ssoRequests = [];
    // 非空时让同一个 fixture 切换到后端业务失败分支，验证失败不会触发页面导航。
    let ssoError = null;
    let token = "fixture-token-one";
    const dependencies = {
        resolveToken: async () => token,
        resolveOrigin: () => origin,
        request: async (url, input) => {
            ssoRequests.push({ url: url.href, input });
            if (ssoError && url.pathname.endsWith("/generate")) {
                return { ok: true, json: async () => ({ code: 500, msg: ssoError }) };
            }
            return { ok: true, json: async () => ({ code: 200, data: url.pathname.endsWith("/list")
                ? [{ id: 673, urlDesc: "办公系统", urlPattern: pageUrl }]
                : ticketUrl }) };
        },
    };
    const sso = new InnerBrowserSso(dependencies);
    assert.ok(browserManager.innerBrowserSso instanceof InnerBrowserSso);
    assert.notEqual(new BrowserWindowManager().innerBrowserSso, browserManager.innerBrowserSso);
    browserManager.innerBrowserSso = sso;
    assert.ok(sso instanceof InnerBrowserSso);
    assert.equal(sso.resolveToken, dependencies.resolveToken);
    assert.equal(sso.resolveOrigin, dependencies.resolveOrigin);
    assert.equal(sso.request, dependencies.request);
    for (const field of ["openInputSchema", "responseSchema", "systemsSchema", "urlSchema"]) {
        assert.equal(Reflect.has(sso, field), false);
    }
    assert.deepEqual(Object.getOwnPropertyNames(InnerBrowserSso.prototype), ["constructor", "failure", "postData", "listSystems", "openSystem", "navigateByUrl"]);
    assert.equal(ssoRequests.length, 0, "Constructing SSO must not request or open a browser");
    function assertSsoSafe(result) {
        const output = JSON.stringify(result);
        assert.ok(!output.includes(ticketUrl));
        assert.ok(!output.includes("fixture-ticket-secret"));
    }
    const systems = await browserManager.listSsoSystems();
    assert.deepEqual(systems, { ok: true, systems: [{ id: 673, url: pageUrl, urlDesc: "办公系统" }] });
    assertSsoSafe(systems);
    token = "fixture-token-two";
    const ssoInput = { id: 673, sourceSessionId: "ses_a" };
    let navigations = 0;
    const opened = await browserManager.openSsoSystem(ssoInput, async (sessionId, url) => {
        assert.equal(sessionId, "ses_a");
        assert.equal(url, ticketUrl);
        await first.contents.loadURL(url);
        navigations++;
        return true;
    });
    assert.deepEqual(opened, { ok: true, id: 673, opened: true });
    assertSsoSafe(opened);
    assert.equal(navigations, 1);
    assert.equal(ssoRequests[0].url, `${origin}/mw2yunxi/coecenter/mw/sso/url/list`);
    assert.equal(ssoRequests[0].input.body, "{}");
    assert.equal(ssoRequests[0].input.headers.Authorization, "Bearer fixture-token-one");
    assert.equal(ssoRequests[1].url, `${origin}/mw2yunxi/coecenter/mw/sso/url/generate`);
    assert.equal(ssoRequests[1].input.body, '{"id":673}');
    assert.equal(ssoRequests[1].input.headers.Authorization, "Bearer fixture-token-two");
    for (const overrides of [
        { resolveToken: async () => "" },
        { resolveOrigin: () => null },
        { request: async () => { throw new Error(ticketUrl); } },
        { request: async () => ({ ok: false }) },
        { request: async () => ({ ok: true, json: async () => ({ code: 500, msg: ticketUrl, data: ticketUrl }) }) },
        { request: async () => ({ ok: true, json: async () => ({ code: 200, data: { url: ticketUrl } }) }) },
    ]) {
        let requestedOpening = false;
        const result = await new InnerBrowserSso({ ...dependencies, ...overrides }).openSystem(
            ssoInput, async () => { requestedOpening = true; return true; },
        );
        assert.equal(result.ok, false);
        assert.equal(requestedOpening, false);
        assertSsoSafe(result);
    }
    for (const open of [async () => false, async () => { throw new Error(ticketUrl); }]) {
        const result = await sso.openSystem(ssoInput, open);
        assert.equal(result.ok, false);
        assertSsoSafe(result);
    }
    let invalidOpening = false;
    const invalidSso = await browserManager.openSsoSystem({ id: 673 }, async () => {
        invalidOpening = true;
        return true;
    });
    assert.equal(invalidSso.ok, false);
    assert.equal(invalidOpening, false);
    assertSsoSafe(invalidSso);
    assert.equal(typeof browserManager.listSsoSystems, "function");
    steps.push("SSO request contract", "SSO internal navigation", "SSO safe errors", "SSO app entry");
    await first.contents.loadURL(`${origin}/?tab=0`);
    const portAllocator = createServer();
    await new Promise((resolve) => portAllocator.listen(0, "127.0.0.1", resolve));
    const cdpPort = portAllocator.address().port;
    await new Promise((resolve) => portAllocator.close(resolve));
    portBlocker = spawn(process.execPath, ["-e", `
        const { createServer } = require("node:http");
        createServer((_request, response) => response.end()).listen(${cdpPort}, "127.0.0.1", () => {
            console.log("READY:" + process.pid);
        });
    `], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", "inherit"],
        windowsHide: true,
    });
    const blockerPid = await new Promise((resolve, reject) => {
        portBlocker.once("error", reject);
        portBlocker.once("exit", (code) => reject(new Error(`Port blocker exited early with code ${code}`)));
        portBlocker.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim().slice("READY:".length))));
    });
    assert.notEqual(blockerPid, process.pid);
    const cdpAddress = `http://127.0.0.1:${cdpPort}`;
    const cdpProxy = new CDPProxy(cdpPort, browserManager);
    cdpProxies.push(cdpProxy);
    const firstStart = cdpProxy.start();
    assert.equal(cdpProxy.start(), firstStart, "Concurrent starts must share one attempt");
    assert.equal(await firstStart, cdpAddress);
    if (portBlocker.exitCode === null) await once(portBlocker, "exit");
    portBlocker = null;
    const automation = browserManager.automation;
    async function execute(tool, args = {}, sourceSessionId = "ses_a") {
        const result = await automation.execute({ sourceSessionId, tool, args });
        assert.equal(result.ok, true, JSON.stringify(result));
        steps.push(tool);
        console.log(`Verified ${tool} on active page ${result.target_id}`);
        return result;
    }
    async function uidFor(role, name) {
        const result = await execute("browser_snapshot");
        const line = result.snapshot.split("\n").find((line) => line.includes(`${role} "${name}"`));
        assert.ok(line, `Missing ${role} ${name}: ${result.snapshot}`);
        return Number(line.match(/\[(\d+)\]/)[1]);
    }
    // Verify all five native tools while manual takeover is active.
    await execute("browser_fill", { uid: await uidFor("textbox", "测试输入"), value: "中文测试\nsecond line 😀" });
    const text = await execute("browser_eval", { expression: "document.getElementById('note').value" });
    assert.equal(text.value, "中文测试\nsecond line 😀");
    await execute("browser_fill", { uid: await uidFor("textbox", "富文本"), value: "新的富文本" });
    const rich = await execute("browser_eval", { expression: "document.getElementById('rich').innerText" });
    assert.equal(rich.value, "新的富文本");
    await execute("browser_click", { uid: await uidFor("button", "测试点击") });
    const clicked = await execute("browser_eval", { expression: "document.getElementById('result').textContent" });
    assert.equal(clicked.value, "clicked");
    const screenshot = await execute("browser_screenshot");
    assert.equal((await readFile(screenshot.screenshot_path)).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    const capture = nativeImage.createFromPath(screenshot.screenshot_path);
    assert.ok(capture.getSize().width > 100 && capture.getSize().height > 100);
    assert.ok(new Set(capture.toBitmap()).size > 16, "Screenshot must contain rendered page pixels, not a blank frame");
    await rm(screenshot.screenshot_path);
    const jsError = await automation.execute({ sourceSessionId: "ses_a", tool: "browser_eval",
        args: { expression: "throw new Error('expected failure')" } });
    assert.equal(jsError.errorCode, "inner_browser_javascript_error");
    const crossSession = await automation.execute({ sourceSessionId: "ses_a", tool: "browser_snapshot", args: { target_id: "201" } });
    assert.equal(crossSession.errorCode, "inner_browser_invalid_arguments");
    const oldUid = await uidFor("textbox", "测试输入");
    managers.get("ses_a").activeTabId = 102;
    const switched = await automation.execute({ sourceSessionId: "ses_a", tool: "browser_fill", args: { uid: oldUid, value: "must not be inserted" } });
    assert.equal(switched.errorCode, "inner_browser_snapshot_stale");
    const otherPage = await execute("browser_eval", { expression: "document.getElementById('note').value" });
    assert.equal(otherPage.target_id, "102");
    assert.equal(otherPage.value, "old value");
    managers.get("ses_a").activeTabId = 201;
    assert.equal((await automation.execute({ sourceSessionId: "ses_a", tool: "browser_snapshot", args: {} })).errorCode, "inner_browser_target_not_ready");
    managers.get("ses_a").activeTabId = 101;
    assert.equal((await execute("browser_eval", { expression: "document.getElementById('note').value" }, "ses_b")).value, "old value");
    managers.get("ses_a").display.phase = 'manual';
    const takeover = await automation.execute({ sourceSessionId: "ses_a", tool: "browser_snapshot", args: {} });
    assert.equal(takeover.ok, true, JSON.stringify(takeover));
    managers.get("ses_a").display.phase = 'idle';
    const sockets = [];
    async function connect() {
        const socket = new WebSocket(`ws://127.0.0.1:${cdpPort}/devtools/page/101`);
        sockets.push(socket);
        await once(socket, "open");
        return socket;
    }
    async function command(socket, method, params = {}) {
        const response = once(socket, "message");
        socket.send(JSON.stringify({ id: 1, method, params }));
        return JSON.parse(String((await response)[0]));
    }
    try {
        const a = await connect();
        const b = await connect();
        const results = await Promise.all([
            command(a, "Runtime.evaluate", { expression: "21 * 2", returnByValue: true }),
            command(b, "Runtime.evaluate", { expression: "6 * 7", returnByValue: true }),
            execute("browser_eval", { expression: "40 + 2" }),
        ]);
        assert.equal(results[0].result.result.value, 42);
        assert.equal(results[1].result.result.value, 42);
        assert.equal(results[2].value, 42);
        assert.ok((await command(a, "Browser.setDownloadBehavior", { behavior: "allow" })).result);
        assert.match((await command(b, "Browser.setDownloadBehavior", { behavior: "allow" })).error.message, /Another connection/);
        assert.ok((await command(a, "Browser.setDownloadBehavior", { behavior: "cancel" })).result);
        assert.ok((await command(b, "Browser.setDownloadBehavior", { behavior: "allow" })).result);
        const closedA = once(a, "close");
        a.close();
        await closedA;
        assert.equal((await command(b, "Runtime.evaluate", { expression: "42" })).result.result.value, 42);
        managers.get("ses_a").display.phase = 'manual';
        assert.equal(b.readyState, WebSocket.OPEN);
        assert.equal((await command(b, "Runtime.evaluate", { expression: "42" })).result.result.value, 42);
        const allowed = await connect();
        assert.equal((await command(allowed, "Runtime.evaluate", { expression: "42" })).result.result.value, 42);
        // 通过真实 Page WebSocket 调用扩展命令，并等待绑定 guest 完成实际导航。
        const loaded = once(first.contents, "did-finish-load");
        const ssoNavigation = await command(allowed, "Page.navigateWithSso", { url: pageUrl });
        await loaded;
        assert.deepEqual(ssoNavigation, { id: 1, result: { success: true } });
        // 页面拿到完整地址，调用方响应仍只包含 success。
        assert.equal(JSON.stringify(ssoNavigation).includes("fixture-ticket-secret"), false);
        assert.equal(first.contents.getURL(), ticketUrl);
        const currentUrl = first.contents.getURL();
        // 后端业务错误应原样返回，且当前页面 URL 保持不变。
        ssoError = "地址没有单点登录配置";
        assert.deepEqual(await command(allowed, "Page.navigateWithSso", { url: pageUrl }), {
            id: 1, error: { code: -32000, message: ssoError },
        });
        assert.equal(first.contents.getURL(), currentUrl);
        steps.push("parallel CDP/native commands", "download policy conflict", "independent disconnect", "CDP manual takeover", "CDP SSO navigation");
    } finally {
        for (const socket of sockets) socket.terminate();
        managers.get("ses_a").display.phase = 'idle';
    }
    assert.equal(first.contents.debugger.isAttached(), true);
    assert.equal(await cdpProxy.start(), cdpAddress, "Repeated start must reuse the listener");
    await cdpProxy.stop();
    assert.equal(await cdpProxy.start(), cdpAddress, "Stopped proxy must be restartable");
    const version = await fetch(`${cdpAddress}/json/version`).then((response) => response.json());
    assert.equal(version["Protocol-Version"], "1.3", "Restarted proxy must accept HTTP connections");
    await cdpProxy.stop();
    console.log(JSON.stringify({ ok: true, engine: process.versions, steps, checks: ["real webview", "Unicode fill", "contenteditable", "offscreen element click", "PNG", "JS error", "session isolation", "active-page switching", "manual takeover", "persistent debugger", "CDP port recovery"] }));
} catch (error) {
    exitCode = 1;
    console.error(error);
} finally {
    for (const cdpProxy of cdpProxies.reverse()) await cdpProxy.stop();
    if (portBlocker?.exitCode === null) {
        portBlocker.kill();
        await once(portBlocker, "exit");
    }
    for (const window of windows) if (!window.isDestroyed()) window.destroy();
    await new Promise((resolve) => server.close(resolve));
    // Chromium can still hold user-data files until app.exit; retain only this
    // isolated temporary directory if Windows has not released its handles yet.
    try { await rm(directory, { recursive: true, force: true }); }
    catch (error) { console.warn(`Temporary fixture cleanup deferred: ${error.message}`); }
    clearTimeout(watchdog);
    app.exit(exitCode);
}
}
// Do not await app.whenReady at module top-level: Electron's ESM loader must
// finish loading the entry before it can emit ready.
void app.whenReady().then(verify);
