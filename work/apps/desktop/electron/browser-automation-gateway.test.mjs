import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import {
  connect as connectTcp,
  createServer as createTcpServer,
} from "node:net";
import test from "node:test";

import WebSocket from "ws";

import {
  BROWSER_AUTOMATION_PORT,
  createBrowserAutomationGateway,
} from "./browser-automation-gateway.mjs";

const GATEWAY_SOURCE = await readFile(
  new URL("./browser-automation-gateway.mjs", import.meta.url),
  "utf8",
);

class FakeDebugger extends EventEmitter {
  /**
   * @param {(method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>} [commandHandler]
   */
  constructor(commandHandler = async (method) => ({ method })) {
    super();
    this.attached = false;
    this.attachCalls = [];
    this.commands = [];
    this.commandHandler = commandHandler;
    this.detachCalls = 0;
  }

  attach(protocolVersion) {
    if (this.attached) throw new Error("Debugger is already attached");
    this.attached = true;
    this.attachCalls.push(protocolVersion);
  }

  detach() {
    if (!this.attached) throw new Error("Debugger is not attached");
    this.attached = false;
    this.detachCalls += 1;
  }

  isAttached() {
    return this.attached;
  }

  async sendCommand(method, params, sessionId) {
    this.commands.push({ method, params, sessionId });
    return this.commandHandler(method, params, sessionId);
  }

  sendEvent(method, params = {}, sessionId) {
    this.emit("message", {}, method, params, sessionId);
  }
}

class FakeWebContents extends EventEmitter {
  /**
   * @param {{
   *   commandHandler?: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>,
   *   title?: string,
   *   url?: string,
   * }} [options]
   */
  constructor({
    commandHandler,
    title = "Example Domain",
    url = "https://example.test/",
  } = {}) {
    super();
    this.debugger = new FakeDebugger(commandHandler);
    this.destroyed = false;
    this.title = title;
    this.url = url;
  }

  getTitle() {
    return this.title;
  }

  getURL() {
    return this.url;
  }

  isDestroyed() {
    return this.destroyed;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("destroyed");
  }
}

function createTargetsHarness(options = {}) {
  const targetsById = new Map();
  const calls = {
    activate: [],
    close: [],
    create: [],
  };
  let activeId = null;
  let nextId = 1;

  function add(id, webContents = new FakeWebContents()) {
    targetsById.set(id, webContents);
    return webContents;
  }

  const adapter = {
    list() {
      return [...targetsById.keys()].map((id) => ({ id, active: id === activeId }));
    },
    create(url) {
      calls.create.push(url);
      const id = `created-${nextId++}`;
      const initialUrl = typeof options.createdInitialUrl === "function"
        ? options.createdInitialUrl(url)
        : options.createdInitialUrl ?? url;
      add(id, new FakeWebContents({ title: "", url: initialUrl }));
      return { id };
    },
    activate(id) {
      calls.activate.push(id);
      if (!targetsById.has(id) || options.activateResult === false) return false;
      activeId = id;
      return true;
    },
    close(id) {
      calls.close.push(id);
      const webContents = targetsById.get(id);
      if (!webContents) return false;
      targetsById.delete(id);
      if (activeId === id) activeId = null;
      webContents.destroy();
      return true;
    },
    resolveWebContents(id) {
      return targetsById.get(id) ?? null;
    },
  };

  return {
    activeId: () => activeId,
    adapter,
    add,
    calls,
    setActive(id) {
      activeId = id;
    },
    targetsById,
  };
}

async function startGateway(t, gatewayOptions = {}, targetOptions = {}) {
  const targets = createTargetsHarness(targetOptions);
  const gateway = createBrowserAutomationGateway({
    port: 0,
    targets: targets.adapter,
    ...gatewayOptions,
  });
  t.after(() => gateway.stop());
  await gateway.start();
  return { gateway, targets };
}

/**
 * @param {string} baseUrl
 * @param {string} path
 * @param {{
 *   body?: string | Buffer,
 *   headers?: Record<string, string>,
 *   host?: string,
 *   method?: string,
 *   origin?: string,
 * }} [options]
 */
function httpResponse(baseUrl, path, {
  body,
  headers = {},
  host,
  method = "GET",
  origin,
} = {}) {
  const url = new URL(path, baseUrl);
  /** @type {Record<string, string>} */
  const requestHeaders = { Connection: "close", ...headers };
  if (host !== undefined) requestHeaders.Host = host;
  if (origin !== undefined) requestHeaders.Origin = origin;
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      headers: requestHeaders,
      hostname: url.hostname,
      method,
      path: `${url.pathname}${url.search}`,
      port: url.port,
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          body: text ? JSON.parse(text) : null,
          headers: response.headers,
          statusCode: response.statusCode,
        });
      });
    });
    request.once("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

function websocketUrl(baseUrl, targetId) {
  return `${baseUrl.replace("http://", "ws://")}/devtools/page/${encodeURIComponent(targetId)}`;
}

function browserWebsocketUrl(baseUrl) {
  return `${baseUrl.replace("http://", "ws://")}/devtools/browser/mobilework-browser`;
}

function openSocket(url, options = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function rejectedUpgrade(url, options = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options);
    const timeout = setTimeout(() => reject(new Error("Timed out waiting for upgrade rejection")), 2_000);
    timeout.unref?.();
    socket.on("error", () => {
      // The HTTP status from unexpected-response is authoritative.
    });
    socket.once("open", () => {
      clearTimeout(timeout);
      reject(new Error("WebSocket upgrade unexpectedly succeeded"));
    });
    socket.once("unexpected-response", (_request, response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        clearTimeout(timeout);
        resolve({
          body: Buffer.concat(chunks).toString("utf8"),
          statusCode: response.statusCode,
        });
      });
    });
  });
}

async function nextSocketJson(socket) {
  const [data, isBinary] = await once(socket, "message");
  assert.equal(isBinary, false);
  return JSON.parse(data.toString("utf8"));
}

function nextSocketMessages(socket, count) {
  return new Promise((resolve) => {
    const messages = [];
    const listener = (data, isBinary) => {
      assert.equal(isBinary, false);
      messages.push(JSON.parse(data.toString("utf8")));
      if (messages.length !== count) return;
      socket.off("message", listener);
      resolve(messages);
    };
    socket.on("message", listener);
  });
}

function sendCommandResponse(socket, payload) {
  return new Promise((resolve) => {
    const listener = (data, isBinary) => {
      assert.equal(isBinary, false);
      const message = JSON.parse(data.toString("utf8"));
      if (message.id !== payload.id) return;
      socket.off("message", listener);
      resolve(message);
    };
    socket.on("message", listener);
    socket.send(JSON.stringify(payload));
  });
}

async function sendCommand(socket, payload) {
  const response = nextSocketJson(socket);
  socket.send(JSON.stringify(payload));
  return response;
}

async function closeSocket(socket) {
  if (socket.readyState === WebSocket.CLOSED) return;
  const closed = once(socket, "close");
  socket.close();
  await closed;
}

async function closeTcpServer(server) {
  if (!server.listening) return;
  await new Promise((resolve) => server.close(resolve));
}

test("uses the public edition port by default and can stop cleanly", async (t) => {
  assert.ok([19222, 19223, 19224].includes(BROWSER_AUTOMATION_PORT));
  const targets = createTargetsHarness();
  const gateway = createBrowserAutomationGateway({ targets: targets.adapter });
  t.after(() => gateway.stop());

  assert.equal(await gateway.start(), `http://127.0.0.1:${BROWSER_AUTOMATION_PORT}`);
  await gateway.stop();
  assert.equal(gateway.browserUrl, null);
});

test("keeps discovery empty and lazily creates and activates a blank target", async (t) => {
  const { gateway, targets } = await startGateway(t);

  assert.deepEqual((await httpResponse(gateway.browserUrl, "/json/list")).body, []);
  const versionWithoutTargets = await httpResponse(gateway.browserUrl, "/json/version");
  assert.equal(versionWithoutTargets.statusCode, 200);
  assert.equal(versionWithoutTargets.body["Protocol-Version"], "1.3");
  assert.equal(
    versionWithoutTargets.body.webSocketDebuggerUrl,
    browserWebsocketUrl(gateway.browserUrl),
  );

  const created = await httpResponse(gateway.browserUrl, "/json/new", { method: "PUT" });
  assert.equal(created.statusCode, 200);
  assert.equal(created.body.id, "created-1");
  assert.equal(created.body.type, "webview");
  assert.equal(created.body.url, "about:blank");
  assert.deepEqual(targets.calls.create, ["about:blank"]);
  assert.deepEqual(targets.calls.activate, ["created-1"]);
  assert.equal(targets.activeId(), "created-1");
});

test("orders the active webview first and exposes direct title and URL values", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const originalTitle = "  title\nwith\u0001control  ";
  targets.add("first", new FakeWebContents({ title: "First", url: "https://first.test/" }));
  targets.add("active", new FakeWebContents({
    title: originalTitle,
    url: "https://active.test/path?q=1",
  }));
  targets.setActive("active");

  const list = (await httpResponse(gateway.browserUrl, "/json/list")).body;
  assert.deepEqual(list.map((target) => target.id), ["active", "first"]);
  assert.equal(list[0].type, "webview");
  assert.equal(list[0].title, originalTitle);
  assert.equal(list[0].url, "https://active.test/path?q=1");
  assert.equal(list[0].description, "");
  assert.equal(list[0].devtoolsFrontendUrl, "");

  const version = (await httpResponse(gateway.browserUrl, "/json/version")).body;
  assert.equal(version.webSocketDebuggerUrl, browserWebsocketUrl(gateway.browserUrl));
  assert.match(list[0].webSocketDebuggerUrl, /\/devtools\/page\/active$/);
});

test("exposes the standard Browser endpoint and routes flattened page sessions", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const webContents = targets.add("browser-target", new FakeWebContents({
    commandHandler: async (method, params) => ({ method, params }),
  }));
  targets.setActive("browser-target");
  const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
  t.after(() => closeSocket(socket));

  const version = await sendCommand(socket, { id: 1, method: "Browser.getVersion" });
  assert.equal(version.result.protocolVersion, "1.3");

  const listed = await sendCommand(socket, { id: 2, method: "Target.getTargets" });
  assert.deepEqual(listed.result.targetInfos.map((target) => target.targetId), ["browser-target"]);
  assert.equal(listed.result.targetInfos[0].type, "webview");

  const attached = await sendCommand(socket, {
    id: 3,
    method: "Target.attachToTarget",
    params: { targetId: "browser-target", flatten: true },
  });
  assert.match(attached.result.sessionId, /^mobilework-session-/);

  const evaluated = await sendCommand(socket, {
    id: 4,
    method: "Runtime.evaluate",
    params: { expression: "document.title" },
    sessionId: attached.result.sessionId,
  });
  assert.equal(evaluated.sessionId, attached.result.sessionId);
  assert.equal(evaluated.result.method, "Runtime.evaluate");
  assert.equal(webContents.debugger.commands.at(-1).sessionId, undefined);

  const focused = await sendCommand(socket, {
    id: 5,
    method: "Emulation.setFocusEmulationEnabled",
    params: { enabled: true },
    sessionId: attached.result.sessionId,
  });
  assert.equal(focused.result.method, "Emulation.setFocusEmulationEnabled");
  assert.equal(webContents.debugger.commands.at(-1).sessionId, undefined);

  const rejectedNavigation = await sendCommand(socket, {
    id: 51,
    method: "Page.navigate",
    params: { url: "ws://127.0.0.1:9222/devtools/page/not-a-navigation-url" },
    sessionId: attached.result.sessionId,
  });
  assert.equal(rejectedNavigation.error.code, -32602);
  assert.equal(rejectedNavigation.sessionId, attached.result.sessionId);
  assert.equal(webContents.debugger.commands.at(-1).method, "Emulation.setFocusEmulationEnabled");

  const browserEvent = nextSocketJson(socket);
  webContents.debugger.sendEvent("Runtime.consoleAPICalled", { type: "log" });
  assert.deepEqual(await browserEvent, {
    method: "Runtime.consoleAPICalled",
    params: { type: "log" },
    sessionId: attached.result.sessionId,
  });

  const activated = await sendCommand(socket, {
    id: 6,
    method: "Target.activateTarget",
    params: { targetId: "browser-target" },
  });
  assert.deepEqual(activated.result, { success: true });

  const denied = await sendCommand(socket, { id: 7, method: "Browser.close" });
  assert.equal(denied.error.code, -32601);
});

test("Browser endpoint creates and closes only registered browser targets", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
  t.after(() => closeSocket(socket));

  const created = await sendCommand(socket, {
    id: 1,
    method: "Target.createTarget",
    params: { url: "https://created.test/", background: false },
  });
  assert.equal(created.result.targetId, "created-1");
  assert.deepEqual(targets.calls.create, ["https://created.test/"]);

  let rejectedId = 10;
  for (const url of [
    "http:foo",
    "https:foo",
    "ws://127.0.0.1:9222/devtools/page/not-a-navigation-url",
  ]) {
    const rejected = await sendCommand(socket, {
      id: rejectedId++,
      method: "Target.createTarget",
      params: { url },
    });
    assert.equal(rejected.error.code, -32602, url);
  }
  assert.deepEqual(targets.calls.create, ["https://created.test/"]);

  const closed = await sendCommand(socket, {
    id: 2,
    method: "Target.closeTarget",
    params: { targetId: "created-1" },
  });
  assert.deepEqual(closed.result, { success: true });
  assert.equal(targets.targetsById.has("created-1"), false);

  const unknown = await sendCommand(socket, {
    id: 3,
    method: "Target.attachToTarget",
    params: { targetId: "not-registered", flatten: true },
  });
  assert.equal(unknown.error.code, -32000);
});

test("Browser Target.createTarget rolls back when activation fails", async (t) => {
  const { gateway, targets } = await startGateway(t, {}, { activateResult: false });
  const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
  t.after(() => closeSocket(socket));

  const response = await sendCommand(socket, {
    id: 1,
    method: "Target.createTarget",
    params: { url: "https://activation-fails.test/" },
  });
  assert.equal(response.error.code, -32000);
  assert.match(response.error.message, /activated/);
  assert.deepEqual(targets.calls.close, ["created-1"]);
  assert.equal(targets.targetsById.size, 0);
});

test("detaching a Browser session leaves the target discoverable", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const webContents = targets.add("detach-target");
  targets.setActive("detach-target");
  const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
  t.after(() => closeSocket(socket));

  const attached = await sendCommand(socket, {
    id: 1,
    method: "Target.attachToTarget",
    params: { targetId: "detach-target", flatten: true },
  });
  const messagesPromise = nextSocketMessages(socket, 2);
  socket.send(JSON.stringify({
    id: 2,
    method: "Target.detachFromTarget",
    params: { sessionId: attached.result.sessionId },
  }));
  const messages = await messagesPromise;
  const detached = messages.find((message) => message.id === 2);
  const detachedEvent = messages.find((message) => message.method === "Target.detachedFromTarget");
  assert.deepEqual(detached.result, {});
  assert.deepEqual(detachedEvent, {
    method: "Target.detachedFromTarget",
    params: { sessionId: attached.result.sessionId, targetId: "detach-target" },
  });
  assert.equal(webContents.debugger.attached, false);

  const listed = await sendCommand(socket, { id: 3, method: "Target.getTargets" });
  assert.deepEqual(listed.result.targetInfos.map((target) => target.targetId), ["detach-target"]);
});

test("accepts raw and url= new-target forms but rejects every explicit non-HTTP URL", async (t) => {
  const { gateway, targets } = await startGateway(
    t,
    {},
    { createdInitialUrl: () => "about:blank" },
  );
  const rawUrl = "https://raw.test/path?a=1&b=two+words";
  const encodedUrl = "http://parameter.test/path?q=hello world";

  const raw = await httpResponse(
    gateway.browserUrl,
    `/json/new?${encodeURIComponent(rawUrl)}`,
    { method: "PUT" },
  );
  const parameter = await httpResponse(
    gateway.browserUrl,
    `/json/new?url=${encodeURIComponent(encodedUrl)}`,
    { method: "PUT" },
  );
  assert.equal(raw.statusCode, 200);
  assert.equal(raw.body.url, rawUrl);
  assert.equal(parameter.statusCode, 200);
  assert.equal(parameter.body.url, "http://parameter.test/path?q=hello%20world");
  assert.deepEqual(targets.calls.create, [
    rawUrl,
    "http://parameter.test/path?q=hello%20world",
  ]);

  for (const value of [
    "about:blank",
    "file:///tmp/a",
    "data:text/plain,x",
    "chrome://settings",
    "http:foo",
    "https:foo",
    "ws://127.0.0.1:9222/devtools/page/not-a-navigation-url",
  ]) {
    const response = await httpResponse(
      gateway.browserUrl,
      `/json/new?url=${encodeURIComponent(value)}`,
      { method: "PUT" },
    );
    assert.equal(response.statusCode, 400, value);
  }
});

test("requires PUT for the state-changing new-target endpoint", async (t) => {
  const { gateway, targets } = await startGateway(t);

  const response = await httpResponse(gateway.browserUrl, "/json/new");
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers.allow, "PUT");
  assert.equal(targets.targetsById.size, 0);
});

test("activates and closes targets through standard HTTP routes", async (t) => {
  const { gateway, targets } = await startGateway(t);
  targets.add("one");
  targets.add("two");
  targets.setActive("one");

  const activated = await httpResponse(gateway.browserUrl, "/json/activate/two");
  assert.equal(activated.statusCode, 200);
  assert.equal(targets.activeId(), "two");

  const closed = await httpResponse(gateway.browserUrl, "/json/close/two");
  assert.equal(closed.statusCode, 200);
  assert.equal(targets.targetsById.has("two"), false);
  assert.deepEqual(((await httpResponse(gateway.browserUrl, "/json/list")).body).map((item) => item.id), ["one"]);
  assert.equal((await httpResponse(gateway.browserUrl, "/json/activate/missing")).statusCode, 404);
});

test("broadcasts one destruction event when HTTP closes an attached target", async (t) => {
  const { gateway } = await startGateway(t);
  const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
  t.after(() => closeSocket(socket));
  await sendCommand(socket, { id: 1, method: "Target.setDiscoverTargets", params: { discover: true } });

  const createdEvent = nextSocketJson(socket);
  const created = await httpResponse(gateway.browserUrl, "/json/new", { method: "PUT" });
  assert.equal((await createdEvent).method, "Target.targetCreated");
  const attached = await sendCommand(socket, {
    id: 2,
    method: "Target.attachToTarget",
    params: { targetId: created.body.id, flatten: true },
  });

  const lifecycleMessages = nextSocketMessages(socket, 2);
  const closed = await httpResponse(gateway.browserUrl, `/json/close/${created.body.id}`);
  assert.equal(closed.statusCode, 200);
  const messages = await lifecycleMessages;
  assert.deepEqual(messages.map((message) => message.method), [
    "Target.detachedFromTarget",
    "Target.targetDestroyed",
  ]);
  assert.deepEqual(messages[0].params, {
    sessionId: attached.result.sessionId,
    targetId: created.body.id,
  });

  const listed = await sendCommandResponse(socket, { id: 3, method: "Target.getTargets" });
  assert.deepEqual(listed.result.targetInfos, []);
});

test("broadcasts one destruction event when Browser CDP closes an unattached target", async (t) => {
  const { gateway } = await startGateway(t);
  const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
  t.after(() => closeSocket(socket));
  await sendCommand(socket, { id: 1, method: "Target.setDiscoverTargets", params: { discover: true } });

  const createdEvent = nextSocketJson(socket);
  const created = await httpResponse(gateway.browserUrl, "/json/new", { method: "PUT" });
  assert.equal((await createdEvent).method, "Target.targetCreated");

  const messagesPromise = nextSocketMessages(socket, 2);
  socket.send(JSON.stringify({
    id: 2,
    method: "Target.closeTarget",
    params: { targetId: created.body.id },
  }));
  const messages = await messagesPromise;
  assert.equal(messages.filter((message) => message.method === "Target.targetDestroyed").length, 1);
  assert.deepEqual(messages.find((message) => message.id === 2)?.result, { success: true });
});

test("broadcasts one destruction event when Browser CDP closes an attached target", async (t) => {
  const { gateway, targets } = await startGateway(t);
  targets.add("attached-close");
  targets.setActive("attached-close");
  const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
  t.after(() => closeSocket(socket));
  await sendCommandResponse(socket, {
    id: 1,
    method: "Target.setDiscoverTargets",
    params: { discover: true },
  });
  const attached = await sendCommand(socket, {
    id: 2,
    method: "Target.attachToTarget",
    params: { targetId: "attached-close", flatten: true },
  });

  const messagesPromise = nextSocketMessages(socket, 3);
  socket.send(JSON.stringify({
    id: 3,
    method: "Target.closeTarget",
    params: { targetId: "attached-close" },
  }));
  const messages = await messagesPromise;
  assert.equal(messages.filter((message) => message.method === "Target.targetDestroyed").length, 1);
  assert.deepEqual(
    messages.find((message) => message.method === "Target.detachedFromTarget")?.params,
    { sessionId: attached.result.sessionId, targetId: "attached-close" },
  );
  assert.deepEqual(messages.find((message) => message.id === 3)?.result, { success: true });
});

test("keeps a renderer-gone target discoverable while detaching its Browser session", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const webContents = targets.add("renderer-gone");
  targets.setActive("renderer-gone");
  const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
  t.after(() => closeSocket(socket));
  const attached = await sendCommand(socket, {
    id: 1,
    method: "Target.attachToTarget",
    params: { targetId: "renderer-gone", flatten: true },
  });

  const detachedEvent = nextSocketJson(socket);
  webContents.emit("render-process-gone");
  assert.deepEqual(await detachedEvent, {
    method: "Target.detachedFromTarget",
    params: { sessionId: attached.result.sessionId, targetId: "renderer-gone" },
  });
  const listed = await sendCommand(socket, { id: 2, method: "Target.getTargets" });
  assert.deepEqual(listed.result.targetInfos.map((target) => target.targetId), ["renderer-gone"]);
});

test("rejects malformed Browser endpoint escapes as not found", async (t) => {
  const { gateway } = await startGateway(t);
  const malformedUrl = `${gateway.browserUrl.replace("http://", "ws://")}/devtools/browser/%`;
  const rejected = await rejectedUpgrade(malformedUrl);
  assert.equal(rejected.statusCode, 404);
});

test("rolls back a newly created target when activation fails", async (t) => {
  const { gateway, targets } = await startGateway(t, {}, { activateResult: false });

  const response = await httpResponse(gateway.browserUrl, "/json/new?https%3A%2F%2Fexample.test", {
    method: "PUT",
  });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(targets.calls.close, ["created-1"]);
  assert.equal(targets.targetsById.size, 0);
});

test("rejects invalid Host and every Origin on HTTP and WebSocket requests", async (t) => {
  const { gateway, targets } = await startGateway(t);
  targets.add("secure");
  targets.setActive("secure");

  assert.equal((await httpResponse(gateway.browserUrl, "/json/list", { host: "evil.test" })).statusCode, 403);
  assert.equal((await httpResponse(gateway.browserUrl, "/json/list", { origin: "http://evil.test" })).statusCode, 403);

  const wsUrl = websocketUrl(gateway.browserUrl, "secure");
  const badHost = await rejectedUpgrade(wsUrl, { headers: { Host: "evil.test" } });
  const withOrigin = await rejectedUpgrade(wsUrl, { origin: "http://evil.test" });
  assert.equal(badHost.statusCode, 403);
  assert.equal(withOrigin.statusCode, 403);
  assert.equal(targets.targetsById.get("secure").debugger.attachCalls.length, 0);
});

test("attaches only for WebSocket, rejects a second connection with 409, and detaches on close", async (t) => {
  let markDisconnected;
  const disconnected = new Promise((resolve) => {
    markDisconnected = resolve;
  });
  const { gateway, targets } = await startGateway(t, {
    onAudit(event) {
      if (event.event === "client-disconnected" && event.tabId === "attached") markDisconnected();
    },
  });
  const webContents = targets.add("attached");
  targets.setActive("attached");

  await httpResponse(gateway.browserUrl, "/json/list");
  assert.equal(webContents.debugger.attached, false);

  const socket = await openSocket(websocketUrl(gateway.browserUrl, "attached"));
  assert.deepEqual(webContents.debugger.attachCalls, ["1.3"]);
  const rejected = await rejectedUpgrade(websocketUrl(gateway.browserUrl, "attached"));
  assert.equal(rejected.statusCode, 409);
  assert.deepEqual(((await httpResponse(gateway.browserUrl, "/json/list")).body).map((item) => item.id), ["attached"]);

  await closeSocket(socket);
  await disconnected;
  assert.equal(webContents.debugger.attached, false);
  assert.equal(webContents.debugger.detachCalls, 1);
});

test("cleans up debugger attachment when the WebSocket handshake fails", async (t) => {
  let markDisconnected;
  const disconnected = new Promise((resolve) => {
    markDisconnected = resolve;
  });
  const { gateway, targets } = await startGateway(t, {
    onAudit(event) {
      if (event.event === "client-disconnected" && event.tabId === "bad-handshake") {
        markDisconnected();
      }
    },
  });
  const webContents = targets.add("bad-handshake");
  targets.setActive("bad-handshake");
  const url = new URL(gateway.browserUrl);

  const responseText = await new Promise((resolve, reject) => {
    const socket = connectTcp(Number(url.port), url.hostname);
    const chunks = [];
    socket.once("connect", () => {
      socket.write(
        "GET /devtools/page/bad-handshake HTTP/1.1\r\n" +
        `Host: ${url.host}\r\n` +
        "Connection: Upgrade\r\n" +
        "Upgrade: websocket\r\n" +
        "Sec-WebSocket-Version: 13\r\n\r\n",
      );
    });
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.once("error", reject);
    socket.once("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });

  assert.match(responseText, /^HTTP\/1\.1 400 /);
  await disconnected;
  assert.deepEqual(webContents.debugger.attachCalls, ["1.3"]);
  assert.equal(webContents.debugger.detachCalls, 1);
  assert.equal(webContents.debugger.attached, false);
});

test("uses a pure blacklist: benign unlisted methods pass and dangerous methods are denied", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const webContents = targets.add("policy", new FakeWebContents({
    commandHandler: async (method, params) => ({ method, params }),
  }));
  targets.setActive("policy");
  const socket = await openSocket(websocketUrl(gateway.browserUrl, "policy"));
  t.after(() => closeSocket(socket));

  const allowed = await sendCommand(socket, {
    id: 1,
    method: "DOMSnapshot.captureSnapshot",
    params: { computedStyles: [] },
  });
  assert.equal(allowed.result.method, "DOMSnapshot.captureSnapshot");

  const blockedDomains = [
    "Browser", "Debugger", "Fetch", "HeapProfiler", "IO", "Memory",
    "Profiler", "Security", "Storage", "SystemInfo", "Target", "Tracing",
  ];
  const blockedMethods = [
    "DOM.setFileInputFiles",
    "Network.clearBrowserCache",
    "Network.clearBrowserCookies",
    "Network.emulateNetworkConditions",
    "Network.getAllCookies",
    "Network.getCookies",
    "Network.getResponseBody",
    "Network.setCookie",
    "Network.setCookies",
    "Network.setExtraHTTPHeaders",
    "Network.setRequestInterception",
    "Page.addScriptToEvaluateOnNewDocument",
    "Page.close",
    "Page.crash",
    "Page.setBypassCSP",
    "Page.setDownloadBehavior",
  ];
  let id = 10;
  for (const domain of blockedDomains) {
    const response = await sendCommand(socket, { id: id++, method: `${domain}.probe` });
    assert.equal(response.error.code, -32601, domain);
  }
  for (const method of blockedMethods) {
    const response = await sendCommand(socket, { id: id++, method });
    assert.equal(response.error.code, -32601, method);
  }
  assert.deepEqual(webContents.debugger.commands.map((command) => command.method), [
    "DOMSnapshot.captureSnapshot",
  ]);
});

test("restricts Page.navigate to HTTP and HTTPS while forwarding a safe URL", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const webContents = targets.add("navigate");
  targets.setActive("navigate");
  const socket = await openSocket(websocketUrl(gateway.browserUrl, "navigate"));
  t.after(() => closeSocket(socket));

  const safe = await sendCommand(socket, {
    id: 1,
    method: "Page.navigate",
    params: { url: "https://safe.test/a b" },
  });
  assert.equal(safe.result.method, "Page.navigate");

  let id = 2;
  for (const url of [
    "about:blank",
    "file:///tmp/x",
    "data:text/html,x",
    "devtools://x",
    "chrome://settings",
    "http:foo",
    "https:foo",
    "ws://127.0.0.1:9222/devtools/page/not-a-navigation-url",
  ]) {
    const response = await sendCommand(socket, {
      id: id++,
      method: "Page.navigate",
      params: { url },
    });
    assert.equal(response.error.code, -32602, url);
  }
  assert.equal(webContents.debugger.commands.length, 1);
  assert.equal(webContents.debugger.commands[0].params.url, "https://safe.test/a b");
});

test("forwards all debugger events including session-scoped events", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const webContents = targets.add("events");
  targets.setActive("events");
  const socket = await openSocket(websocketUrl(gateway.browserUrl, "events"));
  t.after(() => closeSocket(socket));

  const firstMessage = nextSocketJson(socket);
  webContents.debugger.sendEvent("Network.requestWillBeSent", { requestId: "r1" });
  assert.deepEqual(await firstMessage, {
    method: "Network.requestWillBeSent",
    params: { requestId: "r1" },
  });

  const secondMessage = nextSocketJson(socket);
  webContents.debugger.sendEvent("Custom.unlistedEvent", { value: 42 }, "session-1");
  assert.deepEqual(await secondMessage, {
    method: "Custom.unlistedEvent",
    params: { value: 42 },
    sessionId: "session-1",
  });
});

test("pins 64 MiB defaults and enforces inbound, response, HTTP, and predicted buffer limits", async (t) => {
  for (const name of [
    "DEFAULT_MAX_MESSAGE_BYTES",
    "DEFAULT_MAX_BUFFERED_BYTES",
    "DEFAULT_MAX_RESPONSE_BYTES",
  ]) {
    assert.match(GATEWAY_SOURCE, new RegExp(`const ${name} = 64 \\* 1024 \\* 1024;`));
  }

  await t.test("inbound message limit", async (t) => {
    const { gateway, targets } = await startGateway(t, { maxMessageBytes: 64 });
    targets.add("inbound");
    targets.setActive("inbound");
    const socket = await openSocket(websocketUrl(gateway.browserUrl, "inbound"));
    const closed = once(socket, "close");
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "x".repeat(200) } }));
    const [code] = await closed;
    assert.equal(code, 1009);
  });

  await t.test("CDP response limit", async (t) => {
    const { gateway, targets } = await startGateway(t, {
      maxResponseBytes: 128,
    });
    targets.add("response", new FakeWebContents({
      commandHandler: async () => ({ value: "x".repeat(1_000) }),
    }));
    targets.setActive("response");
    const socket = await openSocket(websocketUrl(gateway.browserUrl, "response"));
    t.after(() => closeSocket(socket));
    const response = await sendCommand(socket, { id: 1, method: "Runtime.evaluate" });
    assert.equal(response.error.code, -32000);
    assert.match(response.error.message, /size limit/);
  });

  await t.test("Browser session response limit preserves sessionId", async (t) => {
    const { gateway, targets } = await startGateway(t, { maxResponseBytes: 160 });
    targets.add("browser-response", new FakeWebContents({
      commandHandler: async () => ({ value: "x".repeat(1_000) }),
    }));
    targets.setActive("browser-response");
    const socket = await openSocket(browserWebsocketUrl(gateway.browserUrl));
    t.after(() => closeSocket(socket));
    const attached = await sendCommand(socket, {
      id: 1,
      method: "Target.attachToTarget",
      params: { targetId: "browser-response", flatten: true },
    });
    const response = await sendCommand(socket, {
      id: 2,
      method: "Runtime.evaluate",
      sessionId: attached.result.sessionId,
    });
    assert.equal(response.error.code, -32000);
    assert.equal(response.sessionId, attached.result.sessionId);
  });

  await t.test("HTTP response limit", async (t) => {
    const { gateway, targets } = await startGateway(t, { maxResponseBytes: 100 });
    targets.add("http-limit", new FakeWebContents({ title: "x".repeat(1_000) }));
    targets.setActive("http-limit");
    const response = await httpResponse(gateway.browserUrl, "/json/list");
    assert.equal(response.statusCode, 503);
    assert.match(response.body.error, /size limit/);
  });

  await t.test("predicted outbound buffer limit", async (t) => {
    const { gateway, targets } = await startGateway(t, {
      maxBufferedBytes: 100,
      maxResponseBytes: 1_000,
    });
    const webContents = targets.add("buffer");
    targets.setActive("buffer");
    const socket = await openSocket(websocketUrl(gateway.browserUrl, "buffer"));
    const closed = once(socket, "close");
    webContents.debugger.sendEvent("Runtime.consoleAPICalled", { value: "x".repeat(300) });
    const [code] = await closed;
    assert.equal(code, 1013);
  });
});

test("cleans up EADDRINUSE startup state and retries successfully on the same gateway", async (t) => {
  const blocker = createTcpServer();
  t.after(() => closeTcpServer(blocker));
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
  });
  const address = blocker.address();
  assert.ok(address && typeof address !== "string");

  const targets = createTargetsHarness();
  const gateway = createBrowserAutomationGateway({
    port: address.port,
    targets: targets.adapter,
  });
  t.after(() => gateway.stop());
  await assert.rejects(
    gateway.start(),
    (error) => error instanceof Error && "code" in error && error.code === "EADDRINUSE",
  );
  assert.equal(gateway.browserUrl, null);

  await closeTcpServer(blocker);
  assert.equal(await gateway.start(), `http://127.0.0.1:${address.port}`);
});

test("stop detaches clients and the same gateway can restart", async (t) => {
  const { gateway, targets } = await startGateway(t);
  const webContents = targets.add("restart");
  targets.setActive("restart");
  const socket = await openSocket(websocketUrl(gateway.browserUrl, "restart"));
  const socketClosed = once(socket, "close");

  await gateway.stop();
  await socketClosed;
  assert.equal(webContents.debugger.detachCalls, 1);
  assert.equal(gateway.browserUrl, null);

  const restartedUrl = await gateway.start();
  assert.match(restartedUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await httpResponse(restartedUrl, "/json/list")).statusCode, 200);
});
