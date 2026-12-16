import { resolveRuntimeAppIdentity } from "./runtime-app-identity.mjs";
import { createServer } from "node:http";

import WebSocket, { WebSocketServer } from "ws";

export const BROWSER_AUTOMATION_PORT = resolveRuntimeAppIdentity().browserAutomationPort;

const LOOPBACK_HOST = "127.0.0.1";
const CDP_PROTOCOL_VERSION = "1.3";
const BROWSER_ENDPOINT_ID = "mobilework-browser";
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_CONNECTIONS = 32;
const DEFAULT_MAX_IN_FLIGHT_COMMANDS = 32;
const DEFAULT_MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_BUFFERED_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const TARGET_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const BLOCKED_CDP_DOMAINS = new Set([
  "Browser",
  "Debugger",
  "Fetch",
  "HeapProfiler",
  "IO",
  "Memory",
  "Profiler",
  "Security",
  "Storage",
  "SystemInfo",
  "Target",
  "Tracing",
]);

const BLOCKED_CDP_METHODS = new Set([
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
]);

// The Browser endpoint is a deliberately small facade. Page commands still
// use the blacklist below; only the Target methods needed for tab management
// are handled locally by the gateway.
const BROWSER_FACADE_METHODS = new Set([
  "Browser.getVersion",
  "Browser.getWindowForTarget",
  "Target.attachToTarget",
  "Target.activateTarget",
  "Target.closeTarget",
  "Target.createTarget",
  "Target.detachFromTarget",
  "Target.getBrowserContexts",
  "Target.getTargetInfo",
  "Target.getTargets",
  "Target.setDiscoverTargets",
]);

class CommandTimeoutError extends Error {}

function positiveInteger(value, fallback, name, { allowZero = false } = {}) {
  const resolved = value ?? fallback;
  const minimum = allowZero ? 0 : 1;
  if (!Number.isSafeInteger(resolved) || resolved < minimum) {
    throw new TypeError(`${name} must be ${allowZero ? "a non-negative" : "a positive"} integer.`);
  }
  return resolved;
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function errorMessage(error) {
  return error instanceof Error && error.message ? error.message : "CDP command failed.";
}

function safeWebContentsValue(webContents, methodName) {
  try {
    const value = webContents[methodName]();
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

function isDestroyed(webContents) {
  try {
    return webContents.isDestroyed();
  } catch {
    return true;
  }
}

function validateTargetId(value) {
  return typeof value === "string" && TARGET_ID_PATTERN.test(value);
}

function validateTargetsAdapter(targets) {
  const methods = ["list", "create", "activate", "close", "resolveWebContents"];
  if (!targets || typeof targets !== "object" || Array.isArray(targets)) {
    throw new TypeError("targets must be a browser target adapter.");
  }
  for (const method of methods) {
    if (typeof targets[method] !== "function") {
      throw new TypeError(`targets.${method} must be a function.`);
    }
  }
  return targets;
}

function validateWebContents(webContents) {
  return Boolean(
    webContents &&
    typeof webContents.on === "function" &&
    typeof webContents.removeListener === "function" &&
    typeof webContents.isDestroyed === "function" &&
    typeof webContents.getURL === "function" &&
    typeof webContents.getTitle === "function" &&
    webContents.debugger &&
    typeof webContents.debugger.attach === "function" &&
    typeof webContents.debugger.detach === "function" &&
    typeof webContents.debugger.isAttached === "function" &&
    typeof webContents.debugger.sendCommand === "function" &&
    typeof webContents.debugger.on === "function" &&
    typeof webContents.debugger.removeListener === "function"
  );
}

function automationNavigationUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!/^https?:\/\//i.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function newTargetUrl(requestUrl) {
  const rawQuery = requestUrl.search.startsWith("?") ? requestUrl.search.slice(1) : "";
  if (!rawQuery) return "about:blank";
  try {
    if (rawQuery.startsWith("url=")) {
      const params = new URLSearchParams(rawQuery);
      if (params.size !== 1 || params.getAll("url").length !== 1) return null;
      const value = params.get("url") ?? "";
      return automationNavigationUrl(value);
    }
    return automationNavigationUrl(decodeURIComponent(rawQuery));
  } catch {
    return null;
  }
}

function decodeTargetId(value) {
  try {
    const decoded = decodeURIComponent(value);
    return validateTargetId(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function cdpMethodBlocked(method) {
  if (typeof method !== "string") return true;
  const separator = method.indexOf(".");
  if (separator <= 0 || separator === method.length - 1) return true;
  return BLOCKED_CDP_DOMAINS.has(method.slice(0, separator)) ||
    BLOCKED_CDP_METHODS.has(method);
}

function jsonHeaders(body, extraHeaders = {}) {
  return {
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  };
}

function rejectUpgrade(socket, statusCode, statusText, message) {
  if (socket.destroyed) return;
  const body = JSON.stringify({ error: message });
  const serializedHeaders = Object.entries(jsonHeaders(body, { Connection: "close" }))
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join("");
  socket.end(`HTTP/1.1 ${statusCode} ${statusText}\r\n${serializedHeaders}\r\n${body}`);
}

function requestHasBody(request) {
  if (request.headers["transfer-encoding"] !== undefined) return true;
  const value = request.headers["content-length"];
  if (value === undefined) return false;
  const parsed = Number(value);
  return !Number.isFinite(parsed) || parsed > 0;
}

function requestSecurityFailure(request, port) {
  const host = typeof request.headers.host === "string"
    ? request.headers.host.trim().toLowerCase()
    : "";
  if (host !== `${LOOPBACK_HOST}:${port}` && host !== `localhost:${port}`) {
    return "Host is not allowed.";
  }
  if (request.headers.origin !== undefined) return "Origin-bearing requests are not allowed.";
  return null;
}

/**
 * Standard loopback DevTools HTTP and Page WebSocket gateway for browser-panel tabs.
 * The target adapter is the only registry; Electron's global WebContents collection is never used.
 */
export function createBrowserAutomationGateway(options = {}) {
  const targets = validateTargetsAdapter(options.targets);
  const configuredPort = positiveInteger(
    options.port,
    BROWSER_AUTOMATION_PORT,
    "port",
    { allowZero: true },
  );
  if (configuredPort > 65_535) throw new RangeError("port must not exceed 65535.");
  const commandTimeoutMs = positiveInteger(
    options.commandTimeoutMs,
    DEFAULT_COMMAND_TIMEOUT_MS,
    "commandTimeoutMs",
  );
  const maxConnections = positiveInteger(
    options.maxConnections,
    DEFAULT_MAX_CONNECTIONS,
    "maxConnections",
  );
  const maxInFlightCommands = positiveInteger(
    options.maxInFlightCommands,
    DEFAULT_MAX_IN_FLIGHT_COMMANDS,
    "maxInFlightCommands",
  );
  const maxMessageBytes = positiveInteger(
    options.maxMessageBytes,
    DEFAULT_MAX_MESSAGE_BYTES,
    "maxMessageBytes",
  );
  const maxBufferedBytes = positiveInteger(
    options.maxBufferedBytes,
    DEFAULT_MAX_BUFFERED_BYTES,
    "maxBufferedBytes",
  );
  const maxResponseBytes = positiveInteger(
    options.maxResponseBytes,
    DEFAULT_MAX_RESPONSE_BYTES,
    "maxResponseBytes",
  );
  const onAudit = typeof options.onAudit === "function" ? options.onAudit : null;

  const sessionsByTargetId = new Map();
  const browserConnections = new Set();
  const browserBindingsByTargetId = new Map();
  let server = null;
  let webSocketServer = null;
  let browserUrl = null;
  let boundPort = null;
  let startPromise = null;
  let stopping = false;
  let globalInFlight = 0;
  let nextBrowserSessionNumber = 1;

  function audit(details) {
    if (!onAudit) return;
    try {
      onAudit(details);
    } catch {
      // Diagnostics must not change the protocol boundary.
    }
  }

  function resolveWebContents(targetId) {
    try {
      const webContents = targets.resolveWebContents(targetId);
      return validateWebContents(webContents) && !isDestroyed(webContents) ? webContents : null;
    } catch {
      return null;
    }
  }

  function targetDescriptor(item, requestedUrl = null) {
    const targetId = typeof item?.id === "string" ? item.id : "";
    if (!validateTargetId(targetId)) return null;
    const webContents = resolveWebContents(targetId);
    if (!webContents || !browserUrl) return null;
    const currentUrl = safeWebContentsValue(webContents, "getURL");
    return {
      description: "",
      devtoolsFrontendUrl: "",
      id: targetId,
      title: safeWebContentsValue(webContents, "getTitle"),
      type: "webview",
      url: currentUrl && (currentUrl !== "about:blank" || !requestedUrl)
        ? currentUrl
        : requestedUrl ?? "about:blank",
      webSocketDebuggerUrl: browserWebSocketUrl(`/devtools/page/${encodeURIComponent(targetId)}`),
    };
  }

  function browserWebSocketUrl(pathname = "") {
    if (!browserUrl) return null;
    const wsBase = browserUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
    return `${wsBase}${pathname}`;
  }

  function targetInfoFromDescriptor(descriptor, attached = false) {
    if (!descriptor) return null;
    return {
      targetId: descriptor.id,
      type: descriptor.type,
      title: descriptor.title,
      url: descriptor.url,
      attached,
      canAccessOpener: false,
    };
  }

  function nextBrowserSessionId() {
    const id = `mobilework-session-${nextBrowserSessionNumber.toString(36)}`;
    nextBrowserSessionNumber += 1;
    return id;
  }

  async function exposedTargets() {
    const listed = await targets.list();
    if (!Array.isArray(listed)) throw new TypeError("targets.list() must return an array.");
    const seen = new Set();
    const inactive = [];
    let active = null;
    for (const item of listed) {
      const descriptor = targetDescriptor(item);
      if (!descriptor || seen.has(descriptor.id)) continue;
      seen.add(descriptor.id);
      if (!active && item?.active === true) active = descriptor;
      else inactive.push(descriptor);
    }
    return active ? [active, ...inactive] : inactive;
  }

  async function exposedTarget(targetId) {
    return (await exposedTargets()).find((descriptor) => descriptor.id === targetId) ?? null;
  }

  function browserConnectionCount() {
    return sessionsByTargetId.size + browserConnections.size;
  }

  function browserTargetAttached(targetId) {
    return Boolean(
      sessionsByTargetId.has(targetId) ||
      browserBindingsByTargetId.has(targetId),
    );
  }

  function browserCommandError(connection, id, code, message, sessionId) {
    commandError(connection.socket, id, code, message, sessionId);
  }

  function removeBrowserBindingListeners(binding) {
    if (!binding?.listenersAttached) return;
    binding.listenersAttached = false;
    binding.webContents.removeListener("destroyed", binding.onTargetDestroyed);
    binding.webContents.removeListener("render-process-gone", binding.onTargetUnavailable);
    binding.debugger.removeListener("detach", binding.onDebuggerDetach);
    binding.debugger.removeListener("message", binding.onDebuggerMessage);
  }

  function sendBindingTargetDestroyed(binding) {
    if (!binding || binding.targetDestroyedSent) return false;
    binding.targetDestroyedSent = true;
    sendBrowserTargetEvent("Target.targetDestroyed", { targetId: binding.targetId });
    return true;
  }

  function closeBrowserBinding(
    binding,
    reason = "target-unavailable",
    { emitDetached = true, targetDestroyed = false } = {},
  ) {
    if (!binding) return false;
    if (binding.closed) {
      if (targetDestroyed) sendBindingTargetDestroyed(binding);
      return false;
    }
    binding.closed = true;
    removeBrowserBindingListeners(binding);
    if (binding.connection.bindingsBySessionId.get(binding.sessionId) === binding) {
      binding.connection.bindingsBySessionId.delete(binding.sessionId);
    }
    if (binding.connection.sessionIdByTargetId.get(binding.targetId) === binding.sessionId) {
      binding.connection.sessionIdByTargetId.delete(binding.targetId);
    }
    if (browserBindingsByTargetId.get(binding.targetId) === binding) {
      browserBindingsByTargetId.delete(binding.targetId);
    }
    if (emitDetached && !binding.connection.closed) {
      sendSocketPayload(binding.connection.socket, {
        method: "Target.detachedFromTarget",
        params: { sessionId: binding.sessionId, targetId: binding.targetId },
      });
    }
    if (targetDestroyed) sendBindingTargetDestroyed(binding);
    for (const command of binding.inFlight.values()) {
      if (!command.responseSent && !binding.connection.closed) {
        command.responseSent = true;
        browserCommandError(binding.connection, command.id, -32000, "Target unavailable.", command.sessionId);
      }
    }
    binding.inFlight.clear();
    try {
      if (!isDestroyed(binding.webContents) && binding.debugger.isAttached()) {
        binding.debugger.detach();
      }
    } catch {
      // Concurrent target teardown owns debugger cleanup.
    }
    audit({
      event: "browser-target-detached",
      reason,
      tabId: binding.targetId,
      sessionId: binding.sessionId,
    });
    return true;
  }

  function closeBrowserConnection(connection, reason = "client-closed") {
    if (!connection || connection.closed) return false;
    connection.closed = true;
    for (const binding of [...connection.bindingsBySessionId.values()]) {
      closeBrowserBinding(binding, reason, { emitDetached: false });
    }
    connection.bindingsBySessionId.clear();
    connection.sessionIdByTargetId.clear();
    browserConnections.delete(connection);
    if (connection.socket?.readyState === WebSocket.OPEN) {
      connection.socket.close(1008, reason.slice(0, 123));
    } else if (connection.socket?.readyState === WebSocket.CONNECTING) {
      connection.socket.terminate();
    }
    audit({ event: "browser-client-disconnected", reason });
    return true;
  }

  function installBrowserBindingListeners(binding) {
    binding.onTargetDestroyed = () => closeBrowserBinding(
      binding,
      "target-destroyed",
      { targetDestroyed: true },
    );
    binding.onTargetUnavailable = () => closeBrowserBinding(binding, "target-unavailable");
    binding.onDebuggerDetach = () => closeBrowserBinding(binding, "debugger-detached");
    binding.onDebuggerMessage = (_event, method, params) => {
      if (binding.closed || typeof method !== "string") return;
      sendSocketPayload(binding.connection.socket, {
        method,
        params: isPlainObject(params) ? params : {},
        sessionId: binding.sessionId,
      });
    };
    binding.webContents.on("destroyed", binding.onTargetDestroyed);
    binding.webContents.on("render-process-gone", binding.onTargetUnavailable);
    binding.debugger.on("detach", binding.onDebuggerDetach);
    binding.debugger.on("message", binding.onDebuggerMessage);
    binding.listenersAttached = true;
  }

  function sendBrowserTargetEvent(method, targetInfo) {
    for (const connection of browserConnections) {
      if (!connection.discoverTargets || connection.closed) continue;
      sendSocketPayload(connection.socket, { method, params: targetInfo });
    }
  }

  async function attachBrowserTarget(connection, targetId) {
    const descriptor = await exposedTarget(targetId);
    if (!descriptor) return { error: "Target unavailable." };
    if (browserTargetAttached(targetId)) return { error: "Target is already attached." };
    const webContents = resolveWebContents(targetId);
    if (!webContents) return { error: "Target unavailable." };
    try {
      if (webContents.debugger.isAttached()) return { error: "Target debugger is already attached." };
      webContents.debugger.attach(CDP_PROTOCOL_VERSION);
    } catch {
      return { error: "Target debugger could not be attached." };
    }
    const binding = {
      closed: false,
      connection,
      debugger: webContents.debugger,
      inFlight: new Map(),
      listenersAttached: false,
      onDebuggerDetach: null,
      onDebuggerMessage: null,
      onTargetDestroyed: null,
      onTargetUnavailable: null,
      sessionId: nextBrowserSessionId(),
      targetId,
      targetDestroyedSent: false,
      webContents,
    };
    browserBindingsByTargetId.set(targetId, binding);
    connection.bindingsBySessionId.set(binding.sessionId, binding);
    connection.sessionIdByTargetId.set(targetId, binding.sessionId);
    installBrowserBindingListeners(binding);
    if (resolveWebContents(targetId) !== webContents) {
      closeBrowserBinding(binding, "target-unavailable", {
        emitDetached: false,
        targetDestroyed: true,
      });
      return { error: "Target unavailable." };
    }
    return { binding };
  }

  function sendJson(response, statusCode, payload, extraHeaders = {}) {
    let body;
    try {
      body = JSON.stringify(payload);
    } catch {
      body = JSON.stringify({ error: "Response serialization failed." });
      statusCode = 500;
    }
    if (Buffer.byteLength(body) > maxResponseBytes) {
      body = JSON.stringify({ error: "HTTP response exceeds the size limit." });
      statusCode = 503;
    }
    response.writeHead(statusCode, jsonHeaders(body, extraHeaders));
    response.end(body);
  }

  function sendHttpError(response, statusCode, message, extraHeaders = {}) {
    sendJson(response, statusCode, { error: message }, extraHeaders);
  }

  async function handleHttpRequest(request, response) {
    const securityFailure = requestSecurityFailure(request, boundPort);
    if (securityFailure) {
      sendHttpError(response, 403, securityFailure, { Connection: "close" });
      return;
    }
    if (requestHasBody(request)) {
      request.resume();
      sendHttpError(response, 400, "Request body is not allowed.", { Connection: "close" });
      return;
    }

    let requestUrl;
    try {
      requestUrl = new URL(request.url ?? "", browserUrl);
    } catch {
      sendHttpError(response, 404, "Not found.");
      return;
    }
    if (requestUrl.hash) {
      sendHttpError(response, 404, "Not found.");
      return;
    }

    if (requestUrl.pathname === "/json/version") {
      if (request.method !== "GET" || requestUrl.search) {
        sendHttpError(response, request.method === "GET" ? 404 : 405, request.method === "GET" ? "Not found." : "Method not allowed.", request.method === "GET" ? {} : { Allow: "GET" });
        return;
      }
      const payload = {
        Browser: "MobileWork Browser Automation Gateway",
        "Protocol-Version": CDP_PROTOCOL_VERSION,
        webSocketDebuggerUrl: browserWebSocketUrl(`/devtools/browser/${BROWSER_ENDPOINT_ID}`),
      };
      sendJson(response, 200, payload);
      return;
    }

    if (requestUrl.pathname === "/json/list") {
      if (request.method !== "GET" || requestUrl.search) {
        sendHttpError(response, request.method === "GET" ? 404 : 405, request.method === "GET" ? "Not found." : "Method not allowed.", request.method === "GET" ? {} : { Allow: "GET" });
        return;
      }
      sendJson(response, 200, await exposedTargets());
      return;
    }

    if (requestUrl.pathname === "/json/new") {
      if (request.method !== "PUT") {
        sendHttpError(response, 405, "Method not allowed.", { Allow: "PUT" });
        return;
      }
      const url = newTargetUrl(requestUrl);
      if (!url) {
        sendHttpError(response, 400, "Target navigation URL must use http or https.");
        return;
      }
      const created = await targets.create(url);
      const targetId = typeof created?.id === "string" ? created.id : "";
      if (!validateTargetId(targetId)) {
        sendHttpError(response, 503, "Browser target creation did not return a valid id.");
        return;
      }
      let activated = false;
      try {
        activated = await targets.activate(targetId) !== false;
      } catch {
        // Creation is transactional from the HTTP client's perspective.
      }
      if (!activated) {
        try { await targets.close(targetId); } catch { /* best-effort rollback */ }
        sendHttpError(response, 503, "Created browser target could not be activated.");
        return;
      }
      const descriptor = targetDescriptor({ id: targetId, active: true }, url);
      if (!descriptor) {
        try { await targets.close(targetId); } catch { /* best-effort rollback */ }
        sendHttpError(response, 503, "Created browser target is unavailable.");
        return;
      }
      sendBrowserTargetEvent("Target.targetCreated", {
        targetInfo: targetInfoFromDescriptor(descriptor, false),
      });
      sendJson(response, 200, descriptor);
      return;
    }

    const activateMatch = /^\/json\/activate\/([^/]+)$/.exec(requestUrl.pathname);
    if (activateMatch) {
      if (request.method !== "GET" || requestUrl.search) {
        sendHttpError(response, request.method === "GET" ? 404 : 405, request.method === "GET" ? "Not found." : "Method not allowed.", request.method === "GET" ? {} : { Allow: "GET" });
        return;
      }
      const targetId = decodeTargetId(activateMatch[1]);
      if (!targetId || !await exposedTarget(targetId) || await targets.activate(targetId) === false) {
        sendHttpError(response, 404, "Target unavailable.");
        return;
      }
      sendJson(response, 200, {});
      return;
    }

    const closeMatch = /^\/json\/close\/([^/]+)$/.exec(requestUrl.pathname);
    if (closeMatch) {
      if (request.method !== "GET" || requestUrl.search) {
        sendHttpError(response, request.method === "GET" ? 404 : 405, request.method === "GET" ? "Not found." : "Method not allowed.", request.method === "GET" ? {} : { Allow: "GET" });
        return;
      }
      const targetId = decodeTargetId(closeMatch[1]);
      if (!targetId || !await exposedTarget(targetId)) {
        sendHttpError(response, 404, "Target unavailable.");
        return;
      }
      const binding = browserBindingsByTargetId.get(targetId) ?? null;
      if (await targets.close(targetId) === false) {
        sendHttpError(response, 404, "Target unavailable.");
        return;
      }
      closeSession(sessionsByTargetId.get(targetId), "target-closed");
      if (binding) closeBrowserBinding(binding, "target-closed", { targetDestroyed: true });
      else sendBrowserTargetEvent("Target.targetDestroyed", { targetId });
      sendJson(response, 200, {});
      return;
    }

    sendHttpError(response, 404, "Not found.");
  }

  function sendSocketPayload(socket, payload) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    let serialized;
    try {
      serialized = JSON.stringify(payload);
    } catch {
      return false;
    }
    let serializedBytes = Buffer.byteLength(serialized);
    if (serializedBytes > maxResponseBytes) {
      if (!Number.isSafeInteger(payload?.id)) {
        socket.close(1009, "Response too large");
        return false;
      }
      serialized = JSON.stringify({
        id: payload.id,
        error: { code: -32000, message: "CDP response exceeds the size limit." },
        ...(typeof payload.sessionId === "string" ? { sessionId: payload.sessionId } : {}),
      });
      serializedBytes = Buffer.byteLength(serialized);
    }
    if (socket.bufferedAmount + serializedBytes > maxBufferedBytes) {
      socket.close(1013, "Client is too slow");
      return false;
    }
    socket.send(serialized);
    return true;
  }

  function commandError(socket, id, code, message, sessionId) {
    const payload = { id, error: { code, message } };
    if (sessionId !== undefined) payload.sessionId = sessionId;
    sendSocketPayload(socket, payload);
  }

  function removeSessionListeners(session) {
    if (!session?.listenersAttached) return;
    session.listenersAttached = false;
    session.webContents.removeListener("destroyed", session.onTargetUnavailable);
    session.webContents.removeListener("render-process-gone", session.onTargetUnavailable);
    session.debugger.removeListener("detach", session.onDebuggerDetach);
    session.debugger.removeListener("message", session.onDebuggerMessage);
  }

  function closeSession(session, reason = "target-unavailable", { failCommands = true } = {}) {
    if (!session || session.closed) return false;
    session.closed = true;
    if (sessionsByTargetId.get(session.targetId) === session) {
      sessionsByTargetId.delete(session.targetId);
    }
    removeSessionListeners(session);
    if (failCommands) {
      for (const command of session.inFlight.values()) {
        if (command.responseSent) continue;
        command.responseSent = true;
        commandError(session.socket, command.id, -32000, "Target unavailable.", command.sessionId);
      }
    }
    session.inFlight.clear();
    try {
      if (!isDestroyed(session.webContents) && session.debugger.isAttached()) {
        session.debugger.detach();
      }
    } catch {
      // Concurrent target teardown owns debugger cleanup.
    }
    if (session.socket) {
      if (session.socket.readyState === WebSocket.OPEN) session.socket.close(1008, reason.slice(0, 123));
      else if (session.socket.readyState === WebSocket.CONNECTING) session.socket.terminate();
    }
    audit({ event: "client-disconnected", reason, tabId: session.targetId });
    return true;
  }

  function installSessionListeners(session) {
    session.onTargetUnavailable = () => closeSession(session, "target-unavailable");
    session.onDebuggerDetach = () => closeSession(session, "debugger-detached");
    session.onDebuggerMessage = (_event, method, params, sessionId) => {
      if (session.closed || typeof method !== "string") return;
      const payload = { method, params: isPlainObject(params) ? params : {} };
      if (typeof sessionId === "string") payload.sessionId = sessionId;
      sendSocketPayload(session.socket, payload);
    };
    session.webContents.on("destroyed", session.onTargetUnavailable);
    session.webContents.on("render-process-gone", session.onTargetUnavailable);
    session.debugger.on("detach", session.onDebuggerDetach);
    session.debugger.on("message", session.onDebuggerMessage);
    session.listenersAttached = true;
  }

  async function executeCommand(session, message) {
    const id = message?.id;
    const method = message?.method;
    const sessionId = message?.sessionId;
    if (!Number.isSafeInteger(id) || id < 0 || typeof method !== "string") {
      commandError(session.socket, Number.isSafeInteger(id) ? id : null, -32600, "Invalid CDP request.");
      return;
    }
    if (sessionId !== undefined && (typeof sessionId !== "string" || sessionId.length > 256)) {
      commandError(session.socket, id, -32600, "Invalid CDP request.");
      return;
    }
    if (message.params !== undefined && !isPlainObject(message.params)) {
      commandError(session.socket, id, -32602, "CDP params must be an object.", sessionId);
      return;
    }
    if (cdpMethodBlocked(method)) {
      audit({ event: "command-denied", method, reason: "method-blocked", tabId: session.targetId });
      commandError(session.socket, id, -32601, "CDP method is not allowed.", sessionId);
      return;
    }
    if (method === "Page.navigate" && !automationNavigationUrl(message.params?.url)) {
      audit({ event: "command-denied", method, reason: "unsafe-navigation", tabId: session.targetId });
      commandError(session.socket, id, -32602, "Page.navigate target navigation URL must use http or https.", sessionId);
      return;
    }
    if (resolveWebContents(session.targetId) !== session.webContents) {
      commandError(session.socket, id, -32000, "Target unavailable.", sessionId);
      closeSession(session, "target-unavailable", { failCommands: false });
      return;
    }
    if (session.inFlight.size >= maxInFlightCommands || globalInFlight >= maxInFlightCommands) {
      commandError(session.socket, id, -32000, "Too many CDP commands are in flight.", sessionId);
      return;
    }

    const token = Symbol("cdp-command");
    const command = { id, responseSent: false, sessionId };
    session.inFlight.set(token, command);
    globalInFlight += 1;
    audit({ event: "command-allowed", method, tabId: session.targetId });
    let timeout;
    try {
      const result = await Promise.race([
        sessionId === undefined
          ? session.debugger.sendCommand(method, message.params ?? {})
          : session.debugger.sendCommand(method, message.params ?? {}, sessionId),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new CommandTimeoutError("CDP command timed out.")),
            commandTimeoutMs,
          );
          timeout.unref?.();
        }),
      ]);
      if (!command.responseSent && !session.closed) {
        const payload = { id, result: result ?? {} };
        if (sessionId !== undefined) payload.sessionId = sessionId;
        command.responseSent = sendSocketPayload(session.socket, payload);
      }
    } catch (error) {
      if (!command.responseSent && !session.closed) {
        command.responseSent = true;
        commandError(session.socket, id, -32000, errorMessage(error), sessionId);
      }
      if (error instanceof CommandTimeoutError) closeSession(session, "command-timeout");
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      session.inFlight.delete(token);
      globalInFlight = Math.max(0, globalInFlight - 1);
    }
  }

  function browserConnectionBinding(connection, sessionId) {
    if (typeof sessionId !== "string" || sessionId.length > 256) return null;
    return connection.bindingsBySessionId.get(sessionId) ?? null;
  }

  async function executeBrowserPageCommand(connection, message, binding) {
    const id = message.id;
    const method = message.method;
    const sessionId = message.sessionId;
    if (cdpMethodBlocked(method)) {
      audit({ event: "command-denied", method, reason: "method-blocked", tabId: binding.targetId });
      browserCommandError(connection, id, -32601, "CDP method is not allowed.", sessionId);
      return;
    }
    if (method === "Page.navigate" && !automationNavigationUrl(message.params?.url)) {
      audit({ event: "command-denied", method, reason: "unsafe-navigation", tabId: binding.targetId });
      browserCommandError(connection, id, -32602, "Page.navigate target navigation URL must use http or https.", sessionId);
      return;
    }
    if (binding.closed || resolveWebContents(binding.targetId) !== binding.webContents) {
      browserCommandError(connection, id, -32000, "Target unavailable.", sessionId);
      closeBrowserBinding(binding, "target-unavailable");
      return;
    }
    if (binding.inFlight.size >= maxInFlightCommands || globalInFlight >= maxInFlightCommands) {
      browserCommandError(connection, id, -32000, "Too many CDP commands are in flight.", sessionId);
      return;
    }

    const token = Symbol("browser-cdp-command");
    const command = { id, responseSent: false, sessionId };
    binding.inFlight.set(token, command);
    globalInFlight += 1;
    audit({ event: "command-allowed", method, tabId: binding.targetId, sessionId });
    let timeout;
    try {
      // Electron's debugger is already attached to this WebContents. The
      // Browser facade's session id is a transport-level id, not an Electron
      // child-session id, so it must not be passed to sendCommand().
      const result = await Promise.race([
        binding.debugger.sendCommand(method, message.params ?? {}),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new CommandTimeoutError("CDP command timed out.")),
            commandTimeoutMs,
          );
          timeout.unref?.();
        }),
      ]);
      if (!command.responseSent && !binding.closed && !connection.closed) {
        command.responseSent = sendSocketPayload(connection.socket, {
          id,
          result: result ?? {},
          sessionId,
        });
      }
    } catch (error) {
      if (!command.responseSent && !binding.closed && !connection.closed) {
        command.responseSent = true;
        browserCommandError(connection, id, -32000, errorMessage(error), sessionId);
      }
      if (error instanceof CommandTimeoutError) closeBrowserBinding(binding, "command-timeout");
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      binding.inFlight.delete(token);
      globalInFlight = Math.max(0, globalInFlight - 1);
    }
  }

  async function executeBrowserCommand(connection, message) {
    const id = message?.id;
    const method = message?.method;
    const sessionId = message?.sessionId;
    if (!Number.isSafeInteger(id) || id < 0 || typeof method !== "string") {
      commandError(connection.socket, Number.isSafeInteger(id) ? id : null, -32600, "Invalid CDP request.");
      return;
    }
    if (sessionId !== undefined && (typeof sessionId !== "string" || sessionId.length > 256)) {
      commandError(connection.socket, id, -32600, "Invalid CDP request.");
      return;
    }
    if (message.params !== undefined && !isPlainObject(message.params)) {
      commandError(connection.socket, id, -32602, "CDP params must be an object.", sessionId);
      return;
    }

    if (sessionId !== undefined) {
      const binding = browserConnectionBinding(connection, sessionId);
      if (!binding) {
        commandError(connection.socket, id, -32000, "Session with given id not found.", sessionId);
        return;
      }
      await executeBrowserPageCommand(connection, message, binding);
      return;
    }

    if (!BROWSER_FACADE_METHODS.has(method)) {
      commandError(connection.socket, id, -32601, "CDP method is not allowed on the browser endpoint.");
      return;
    }

    const params = message.params ?? {};
    switch (method) {
      case "Browser.getVersion":
        sendSocketPayload(connection.socket, {
          id,
          result: {
            protocolVersion: CDP_PROTOCOL_VERSION,
            product: "MobileWork Browser Automation Gateway",
            revision: "mobilework",
            userAgent: "MobileWork Browser Automation Gateway",
            jsVersion: process.versions.v8,
          },
        });
        return;
      case "Browser.getWindowForTarget": {
        const targetId = typeof params.targetId === "string" ? params.targetId : connection.activeTargetId;
        if (!targetId || !await exposedTarget(targetId)) {
          commandError(connection.socket, id, -32000, "Target unavailable.");
          return;
        }
        sendSocketPayload(connection.socket, { id, result: { windowId: 1 } });
        return;
      }
      case "Target.getBrowserContexts":
        sendSocketPayload(connection.socket, { id, result: { browserContextIds: [] } });
        return;
      case "Target.getTargets": {
        const descriptors = await exposedTargets();
        sendSocketPayload(connection.socket, {
          id,
          result: {
            targetInfos: descriptors
              .map((descriptor) => targetInfoFromDescriptor(descriptor, browserTargetAttached(descriptor.id)))
              .filter(Boolean),
          },
        });
        return;
      }
      case "Target.getTargetInfo": {
        const targetId = typeof params.targetId === "string" ? params.targetId : "";
        const descriptor = targetId ? await exposedTarget(targetId) : null;
        if (!descriptor) {
          commandError(connection.socket, id, -32000, "Target unavailable.");
          return;
        }
        sendSocketPayload(connection.socket, {
          id,
          result: { targetInfo: targetInfoFromDescriptor(descriptor, browserTargetAttached(targetId)) },
        });
        return;
      }
      case "Target.attachToTarget": {
        const targetId = typeof params.targetId === "string" ? params.targetId : "";
        if (!validateTargetId(targetId) || params.flatten !== true) {
          commandError(connection.socket, id, -32602, "targetId and flatten=true are required.");
          return;
        }
        const attached = await attachBrowserTarget(connection, targetId);
        if (attached.error) {
          commandError(connection.socket, id, -32000, attached.error);
          return;
        }
        const binding = attached.binding;
        connection.activeTargetId = targetId;
        sendSocketPayload(connection.socket, {
          id,
          result: { sessionId: binding.sessionId },
        });
        return;
      }
      case "Target.detachFromTarget": {
        const requestedSessionId = typeof params.sessionId === "string" ? params.sessionId : "";
        const binding = requestedSessionId
          ? browserConnectionBinding(connection, requestedSessionId)
          : (typeof params.targetId === "string"
            ? browserBindingsByTargetId.get(params.targetId)
            : null);
        if (!binding || binding.connection !== connection) {
          commandError(connection.socket, id, -32000, "Session with given id not found.");
          return;
        }
        sendSocketPayload(connection.socket, { id, result: {} });
        closeBrowserBinding(binding, "client-detached");
        return;
      }
      case "Target.activateTarget": {
        const targetId = typeof params.targetId === "string" ? params.targetId : "";
        if (!targetId || !await exposedTarget(targetId) || await targets.activate(targetId) === false) {
          commandError(connection.socket, id, -32000, "Target unavailable.");
          return;
        }
        connection.activeTargetId = targetId;
        sendSocketPayload(connection.socket, { id, result: { success: true } });
        return;
      }
      case "Target.closeTarget": {
        const targetId = typeof params.targetId === "string" ? params.targetId : "";
        if (!targetId || !await exposedTarget(targetId)) {
          commandError(connection.socket, id, -32000, "Target unavailable.");
          return;
        }
        const binding = browserBindingsByTargetId.get(targetId) ?? null;
        if (await targets.close(targetId) === false) {
          commandError(connection.socket, id, -32000, "Target unavailable.");
          return;
        }
        closeSession(sessionsByTargetId.get(targetId), "target-closed");
        if (binding) closeBrowserBinding(binding, "target-closed", { targetDestroyed: true });
        else sendBrowserTargetEvent("Target.targetDestroyed", { targetId });
        sendSocketPayload(connection.socket, { id, result: { success: true } });
        return;
      }
      case "Target.createTarget": {
        const rawUrl = params.url === undefined ? "about:blank" : params.url;
        const url = rawUrl === "about:blank" ? rawUrl : automationNavigationUrl(rawUrl);
        if (!url) {
          commandError(connection.socket, id, -32602, "Target.createTarget navigation URL must use http or https.");
          return;
        }
        const created = await targets.create(url);
        const targetId = typeof created?.id === "string" ? created.id : "";
        if (!validateTargetId(targetId) || !await exposedTarget(targetId)) {
          if (validateTargetId(targetId)) {
            try { await targets.close(targetId); } catch { /* best-effort rollback */ }
          }
          commandError(connection.socket, id, -32000, "Browser target creation failed.");
          return;
        }
        let activated = false;
        try {
          activated = await targets.activate(targetId) !== false;
        } catch {
          // Creation is transactional from the CDP client's perspective.
        }
        if (!activated) {
          try { await targets.close(targetId); } catch { /* best-effort rollback */ }
          commandError(connection.socket, id, -32000, "Created browser target could not be activated.");
          return;
        }
        connection.activeTargetId = targetId;
        const descriptor = await exposedTarget(targetId);
        if (!descriptor) {
          try { await targets.close(targetId); } catch { /* best-effort rollback */ }
          commandError(connection.socket, id, -32000, "Created browser target is unavailable.");
          return;
        }
        sendBrowserTargetEvent("Target.targetCreated", { targetInfo: targetInfoFromDescriptor(descriptor) });
        sendSocketPayload(connection.socket, { id, result: { targetId } });
        return;
      }
      case "Target.setDiscoverTargets":
        connection.discoverTargets = params.discover === true;
        if (connection.discoverTargets) {
          for (const descriptor of await exposedTargets()) {
            sendSocketPayload(connection.socket, {
              method: "Target.targetCreated",
              params: { targetInfo: targetInfoFromDescriptor(descriptor, browserTargetAttached(descriptor.id)) },
            });
          }
        }
        sendSocketPayload(connection.socket, { id, result: {} });
        return;
      default:
        commandError(connection.socket, id, -32601, "CDP method is not allowed on the browser endpoint.");
    }
  }

  function acceptConnection(socket, session) {
    session.socket = socket;
    audit({ event: "client-connected", tabId: session.targetId });
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        socket.close(1003, "Text messages only");
        return;
      }
      let message;
      try {
        message = JSON.parse(data.toString("utf8"));
      } catch {
        commandError(socket, null, -32700, "Invalid JSON.");
        return;
      }
      if (!isPlainObject(message)) {
        commandError(socket, null, -32600, "Invalid CDP request.");
        return;
      }
      void executeCommand(session, message);
    });
    socket.once("close", () => closeSession(session, "client-closed", { failCommands: false }));
    socket.on("error", () => {
      // The close event owns cleanup.
    });
  }

  function acceptBrowserConnection(socket, connection) {
    connection.socket = socket;
    browserConnections.add(connection);
    audit({ event: "browser-client-connected" });
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        socket.close(1003, "Text messages only");
        return;
      }
      let message;
      try {
        message = JSON.parse(data.toString("utf8"));
      } catch {
        commandError(socket, null, -32700, "Invalid JSON.");
        return;
      }
      if (!isPlainObject(message)) {
        commandError(socket, null, -32600, "Invalid CDP request.");
        return;
      }
      void executeBrowserCommand(connection, message).catch((error) => {
        if (Number.isSafeInteger(message.id)) {
          commandError(socket, message.id, -32000, errorMessage(error), message.sessionId);
        }
      });
    });
    socket.once("close", () => closeBrowserConnection(connection, "client-closed"));
    socket.on("error", () => {
      // The close event owns cleanup.
    });
  }

  async function prepareUpgrade(request) {
    if (browserConnectionCount() >= maxConnections) {
      return { statusCode: 503, statusText: "Service Unavailable", message: "Too many connections." };
    }
    let requestUrl;
    try {
      requestUrl = new URL(request.url ?? "", browserUrl);
    } catch {
      return { statusCode: 404, statusText: "Not Found", message: "Not found." };
    }
    if (requestUrl.search || requestUrl.hash) {
      return { statusCode: 404, statusText: "Not Found", message: "Not found." };
    }
    const browserMatch = /^\/devtools\/browser\/([^/]+)$/.exec(requestUrl.pathname);
    if (browserMatch) {
      if (decodeTargetId(browserMatch[1]) !== BROWSER_ENDPOINT_ID) {
        return { statusCode: 404, statusText: "Not Found", message: "Browser endpoint unavailable." };
      }
      const connection = {
        activeTargetId: null,
        bindingsBySessionId: new Map(),
        closed: false,
        discoverTargets: false,
        sessionIdByTargetId: new Map(),
        socket: null,
      };
      return { connection };
    }
    const match = /^\/devtools\/page\/([^/]+)$/.exec(requestUrl.pathname);
    const targetId = match ? decodeTargetId(match[1]) : null;
    if (!targetId || !await exposedTarget(targetId)) {
      return { statusCode: 404, statusText: "Not Found", message: "Target unavailable." };
    }
    if (sessionsByTargetId.has(targetId)) {
      return { statusCode: 409, statusText: "Conflict", message: "Target is already attached." };
    }
    const webContents = resolveWebContents(targetId);
    if (!webContents) {
      return { statusCode: 404, statusText: "Not Found", message: "Target unavailable." };
    }
    try {
      if (webContents.debugger.isAttached()) {
        return { statusCode: 409, statusText: "Conflict", message: "Target debugger is already attached." };
      }
      webContents.debugger.attach(CDP_PROTOCOL_VERSION);
    } catch {
      return { statusCode: 409, statusText: "Conflict", message: "Target debugger could not be attached." };
    }
    const session = {
      closed: false,
      debugger: webContents.debugger,
      inFlight: new Map(),
      listenersAttached: false,
      onDebuggerDetach: null,
      onDebuggerMessage: null,
      onTargetUnavailable: null,
      socket: null,
      targetId,
      webContents,
    };
    sessionsByTargetId.set(targetId, session);
    installSessionListeners(session);
    if (resolveWebContents(targetId) !== webContents) {
      closeSession(session, "target-unavailable", { failCommands: false });
      return { statusCode: 404, statusText: "Not Found", message: "Target unavailable." };
    }
    return { session };
  }

  async function handleUpgrade(request, socket, head, currentWebSocketServer) {
    const securityFailure = requestSecurityFailure(request, boundPort);
    if (securityFailure) {
      rejectUpgrade(socket, 403, "Forbidden", securityFailure);
      return;
    }
    const resolution = await prepareUpgrade(request);
    if (!resolution.session && !resolution.connection) {
      rejectUpgrade(socket, resolution.statusCode, resolution.statusText, resolution.message);
      return;
    }
    if (stopping || webSocketServer !== currentWebSocketServer) {
      if (resolution.session) closeSession(resolution.session, "gateway-stopping", { failCommands: false });
      rejectUpgrade(socket, 503, "Service Unavailable", "Gateway is stopping.");
      return;
    }
    let accepted = false;
    const cleanupFailedUpgrade = () => {
      if (accepted) return;
      if (resolution.session) closeSession(resolution.session, "upgrade-failed", { failCommands: false });
    };
    socket.once("close", cleanupFailedUpgrade);
    socket.once("error", cleanupFailedUpgrade);
    try {
      currentWebSocketServer.handleUpgrade(request, socket, head, (client) => {
        accepted = true;
        socket.removeListener("close", cleanupFailedUpgrade);
        socket.removeListener("error", cleanupFailedUpgrade);
        if (resolution.session) acceptConnection(client, resolution.session);
        else acceptBrowserConnection(client, resolution.connection);
      });
    } catch {
      cleanupFailedUpgrade();
      rejectUpgrade(socket, 500, "Internal Server Error", "WebSocket upgrade failed.");
    }
  }

  async function closeTransports(currentServer, currentWebSocketServer) {
    for (const connection of [...browserConnections]) {
      closeBrowserConnection(connection, "gateway-stopped");
    }
    await Promise.all([
      currentWebSocketServer
        ? new Promise((resolve) => {
            try {
              currentWebSocketServer.close(() => resolve());
            } catch {
              resolve();
            }
          })
        : Promise.resolve(),
      currentServer?.listening
        ? new Promise((resolve) => {
            currentServer.close(() => resolve());
            currentServer.closeAllConnections?.();
          })
        : Promise.resolve(),
    ]);
  }

  async function start() {
    if (browserUrl) return browserUrl;
    if (startPromise) return startPromise;
    stopping = false;
    startPromise = new Promise((resolve, reject) => {
      const nextServer = createServer((request, response) => {
        void handleHttpRequest(request, response).catch((error) => {
          if (!response.headersSent) sendHttpError(response, 500, errorMessage(error), { Connection: "close" });
          else response.destroy();
        });
      });
      const nextWebSocketServer = new WebSocketServer({
        clientTracking: false,
        maxPayload: maxMessageBytes,
        noServer: true,
        perMessageDeflate: false,
      });
      server = nextServer;
      webSocketServer = nextWebSocketServer;
      nextServer.headersTimeout = 5_000;
      nextServer.keepAliveTimeout = 1_000;
      nextServer.maxConnections = Math.max(maxConnections * 2, 64);
      nextServer.maxHeadersCount = 32;
      nextServer.requestTimeout = 5_000;
      nextServer.on("upgrade", (request, socket, head) => {
        void handleUpgrade(request, socket, head, nextWebSocketServer).catch(() => {
          rejectUpgrade(socket, 500, "Internal Server Error", "WebSocket upgrade failed.");
        });
      });
      const onError = (error) => reject(error);
      nextServer.once("error", onError);
      nextServer.listen({ exclusive: true, host: LOOPBACK_HOST, port: configuredPort }, () => {
        nextServer.removeListener("error", onError);
        const address = nextServer.address();
        if (!address || typeof address === "string") {
          reject(new Error("Browser automation gateway did not receive a TCP address."));
          return;
        }
        boundPort = address.port;
        browserUrl = `http://${LOOPBACK_HOST}:${boundPort}`;
        audit({ event: "gateway-started", host: LOOPBACK_HOST, port: boundPort });
        resolve(browserUrl);
      });
    }).catch(async (error) => {
      const failedServer = server;
      const failedWebSocketServer = webSocketServer;
      server = null;
      webSocketServer = null;
      browserUrl = null;
      boundPort = null;
      await closeTransports(failedServer, failedWebSocketServer);
      throw error;
    }).finally(() => {
      startPromise = null;
    });
    return startPromise;
  }

  async function stop() {
    stopping = true;
    if (startPromise) {
      try {
        await startPromise;
      } catch {
        // Startup cleanup is owned by start().
      }
    }
    for (const session of [...sessionsByTargetId.values()]) closeSession(session, "gateway-stopped");
    for (const connection of [...browserConnections]) closeBrowserConnection(connection, "gateway-stopped");
    const closingServer = server;
    const closingWebSocketServer = webSocketServer;
    server = null;
    webSocketServer = null;
    browserUrl = null;
    boundPort = null;
    globalInFlight = 0;
    await closeTransports(closingServer, closingWebSocketServer);
    audit({ event: "gateway-stopped" });
  }

  return Object.freeze({
    get browserUrl() {
      return browserUrl;
    },
    start,
    stop,
  });
}
