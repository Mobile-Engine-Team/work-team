// Local per-request signing proxy for remote MCP servers whose custom request
// headers must be recomputed on EVERY request (dynamic headers).
//
// opencode writes a *static* header set into opencode.jsonc and cannot resign
// per request. Protocols like 聚智 (Juzhi) require a fresh MD5 signature
// (X-Server-Param / X-CurTime / X-CheckSum) on each call, exactly like the
// 知识问答 (kb-bridge) flow and the model signing proxy (model-proxy.mjs).
//
// So a dynamic-header MCP is registered with its `url` pointing at a loopback
// listener here; per request the proxy looks up the connector's stored config,
// computes fresh signed headers, merges the user's static headers, and forwards
// (streaming SSE verbatim) to the real upstream MCP.
//
// Transport-agnostic: it is a plain HTTP reverse proxy — it forwards whatever
// method/path/body opencode's MCP client sends (works for both the HTTP+SSE and
// the streamable-HTTP transports) and streams the response bytes verbatim.
//
// Per-connector port: each dynamic MCP gets its OWN loopback port so that a
// relative SSE `endpoint` path (resolved by the client against the connection
// origin) routes straight back to this proxy and maps to that one upstream —
// no SSE frame parsing/rewriting needed.
//
// Security: binds 127.0.0.1 only. The registry (incl. appKey) is persisted to
// ~/.mobilework/mcp-proxy-registry.json — the same on-disk exposure as the
// per-workspace connector registry that already stores these secrets.

import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { nodeReadableFromWeb } from "./web-stream.mjs";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { encryptSecret, decryptSecret } from "./secret-vault.mjs";

// Secret fields inside a dynamic-MCP entry.config that must be SM4-encrypted at
// rest (issue #233). appKey is the per-request signing secret; appId /
// capabilityName / bizCode are non-secret identifiers and stay plaintext.
const MCP_ENTRY_SECRET_KEYS = ["appKey", "apiSecret"];

/** Transform an entry's secret config fields with `fn` (encryptSecret on save,
 *  decryptSecret on load). Non-secret fields and the entry shape are preserved.
 *  Exported (underscore) for unit testing without spinning up listeners. */
export function _mapEntrySecrets(entry, fn) {
  if (!entry || typeof entry !== "object" || !entry.config || typeof entry.config !== "object") return entry;
  const config = { ...entry.config };
  for (const k of MCP_ENTRY_SECRET_KEYS) {
    if (typeof config[k] === "string") config[k] = fn(config[k]);
  }
  return { ...entry, config };
}

const FORWARD_TIMEOUT_MS = 120_000; // KB/知识库 generation can be slow

let mcpProxyRegistryFilePath = null;

function registryFile() {
  return mcpProxyRegistryFilePath;
}

function migrateLegacyRegistry(legacyRegistryFilePaths) {
  const target = registryFile();
  if (!target || existsSync(target)) return;
  for (const candidate of legacyRegistryFilePaths) {
    const source = String(candidate ?? "").trim();
    if (!source || source === target || !existsSync(source)) continue;
    const temporary = `${target}.migration-${process.pid}.tmp`;
    try {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(temporary, readFileSync(source));
      renameSync(temporary, target);
      console.log(`[mcp-proxy] migrated registry ${source} -> ${target}`);
    } catch (error) {
      try { rmSync(temporary, { force: true }); } catch { /* best effort */ }
      console.warn(`[mcp-proxy] registry migration failed: ${error?.message || error}`);
    }
    return;
  }
}

// connectorId -> { entry, server, port }
//   entry = { port, upstreamUrl, staticHeaders?, protocol, config }
const running = new Map();
let started = false;

// ---- dynamic-header signers (extensible) ----------------------------------
// Add a new protocol by dropping a signer here (and a matching field registry
// entry on the renderer, dynamic-header-protocols.ts). Each signer maps the
// user-provided config values to a fresh header set, recomputed per request.

/** capabilityName 必须补齐/截断为 24 字符（与 kb-bridge / 磐智 参考实现一致）。 */
function capability24(raw) {
  let s = String(raw || "");
  while (s.length < 24) s += "0";
  return s.slice(0, 24);
}

/**
 * 聚智协议：MD5 签名头，逐请求重新计算（X-Server-Param / X-CurTime / X-CheckSum）。
 * 业务编码 bizCode 现由用户在「静态请求头」里提供，不再由签名器写死。
 */
function signJuzhi(config) {
  const appId = String(config?.appId || "").trim();
  const appKey = String(config?.appKey || "").trim();
  if (!appId || !appKey) return {};
  const csid = `${appId}${capability24(config?.capabilityName)}${randomUUID().replace(/-/g, "")}`;
  const serverParam = { appid: appId, csid };
  // base64(JSON with SORTED keys) — matches python json.dumps(sort_keys=True).
  const xServerParam = Buffer.from(
    JSON.stringify(serverParam, Object.keys(serverParam).sort()),
    "utf8",
  ).toString("base64");
  const xCurTime = String(Math.floor(Date.now() / 1000));
  const xCheckSum = createHash("md5").update(appKey + xCurTime + xServerParam).digest("hex");
  return {
    "X-Server-Param": xServerParam,
    "X-CurTime": xCurTime,
    "X-CheckSum": xCheckSum,
  };
}

const SIGNERS = {
  juzhi: signJuzhi,
};

/** True 表示该协议已支持签名。供上层校验。 */
export function isSupportedProtocol(protocol) {
  return typeof protocol === "string" && Object.prototype.hasOwnProperty.call(SIGNERS, protocol);
}

function signDynamic(protocol, config) {
  const fn = SIGNERS[protocol];
  return fn ? fn(config) : {};
}

// ---- persistence ----------------------------------------------------------

function loadRegistry() {
  try {
    const f = registryFile();
    if (!f || !existsSync(f)) return {};
    const parsed = JSON.parse(readFileSync(f, "utf8"));
    if (!parsed || typeof parsed !== "object") return {};
    // Decrypt SM4-at-rest secrets (issue #233). Legacy plaintext passes through.
    const out = {};
    for (const [id, entry] of Object.entries(parsed)) out[id] = _mapEntrySecrets(entry, decryptSecret);
    return out;
  } catch {
    return {};
  }
}

function persistRegistry() {
  try {
    const f = registryFile();
    if (!f) return;
    mkdirSync(path.dirname(f), { recursive: true });
    const out = {};
    // SM4-encrypt secret config fields before they touch disk (issue #233).
    for (const [id, { entry }] of running) out[id] = _mapEntrySecrets(entry, encryptSecret);
    writeFileSync(f, JSON.stringify(out, null, 2), "utf8");
  } catch (err) {
    console.warn(`[mcp-proxy] persist failed: ${err?.message || err}`);
  }
}

// ---- request forwarding ---------------------------------------------------

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 16_000_000) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Hop-by-hop / host headers we must NOT copy from opencode's inbound request.
const STRIP_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
]);

async function handle(req, res, entry) {
  try {
    const upstream = new URL(entry.upstreamUrl);
    // Forward the SAME path+query opencode requested, but to the upstream origin.
    // opencode connects to http://127.0.0.1:<port><upstreamPath>, and resolves
    // any relative SSE `endpoint` against that origin, so req.url already carries
    // the correct upstream-relative path.
    const target = `${upstream.origin}${req.url}`;

    // Base headers = opencode's inbound headers (minus hop-by-hop), so transport
    // headers like Accept / Mcp-Session-Id reach the upstream untouched.
    /** @type {Record<string, string>} */
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (STRIP_HEADERS.has(k.toLowerCase())) continue;
      if (typeof v === "string") headers[k] = v;
      else if (Array.isArray(v)) headers[k] = v.join(", ");
    }
    // Overlay user static headers, then fresh dynamic signature (highest prio).
    for (const [k, v] of Object.entries(entry.staticHeaders ?? {})) headers[k] = v;
    for (const [k, v] of Object.entries(signDynamic(entry.protocol, entry.config))) headers[k] = v;

    const method = req.method || "GET";
    const hasBody = method !== "GET" && method !== "HEAD";
    const body = hasBody ? await readRawBody(req) : undefined;

    let upstreamRes;
    try {
      upstreamRes = await fetch(target, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      });
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: `MCP 上游请求失败: ${err?.message || err}`,
            hint: "检查网络/VPN 以及鉴权信息是否正确",
          }),
        );
      } else {
        res.destroy();
      }
      return;
    }

    // Mirror status + content-type; stream body bytes verbatim so SSE framing
    // (`data:` / `event:` / blank lines) is preserved exactly.
    const outHeaders = {};
    const ct = upstreamRes.headers.get("content-type");
    if (ct) outHeaders["Content-Type"] = ct;
    const sessionId = upstreamRes.headers.get("mcp-session-id");
    if (sessionId) outHeaders["Mcp-Session-Id"] = sessionId;
    const cacheControl = upstreamRes.headers.get("cache-control");
    if (cacheControl) outHeaders["Cache-Control"] = cacheControl;
    res.writeHead(upstreamRes.status, outHeaders);

    if (!upstreamRes.body) {
      res.end();
      return;
    }
    const nodeStream = nodeReadableFromWeb(upstreamRes.body);
    nodeStream.on("error", () => res.destroy());
    res.on("close", () => nodeStream.destroy());
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err?.message || err) }));
    } else {
      res.destroy();
    }
  }
}

// ---- listeners ------------------------------------------------------------

function listenOn(desiredPort, onRequest) {
  return new Promise((resolve) => {
    const s = createServer(onRequest);
    s.once("error", () => resolve(null));
    s.listen(desiredPort, "127.0.0.1", () => resolve(s));
  });
}

async function ensureListener(id, entry) {
  const prior = running.get(id);
  if (prior) {
    // Same upstream/port already listening → just refresh the config in place.
    prior.entry = { ...entry, port: prior.port };
    return prior.port;
  }
  const onRequest = (req, res) => {
    const cur = running.get(id);
    if (!cur) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `MCP '${id}' 未在签名代理中注册` }));
      return;
    }
    void handle(req, res, cur.entry);
  };
  // Prefer the persisted port so opencode.jsonc's url stays valid across restarts.
  let server = entry.port ? await listenOn(entry.port, onRequest) : null;
  if (!server) server = await listenOn(0, onRequest);
  if (!server) throw new Error("MCP 签名代理端口绑定失败");
  const port = server.address().port;
  running.set(id, { entry: { ...entry, port }, server, port });
  return port;
}

// ---- public API -----------------------------------------------------------

/** Loopback base url opencode should use for a proxied connector (or null). */
export function mcpProxyUrl(id) {
  const cur = running.get(id);
  if (!cur) return null;
  const upstream = new URL(cur.entry.upstreamUrl);
  // Keep the upstream path so relative SSE endpoints resolve back through us.
  return `http://127.0.0.1:${cur.port}${upstream.pathname}${upstream.search}`;
}

/**
 * Register / update a dynamic-header MCP and return the loopback url opencode
 * should point at. `entry` = { upstreamUrl, staticHeaders?, protocol, config }.
 */
export async function upsertMcpProxyEntry(id, entry) {
  if (!id || !entry?.upstreamUrl) return null;
  await startMcpProxy();
  const prior = running.get(id);
  const next = {
    upstreamUrl: entry.upstreamUrl,
    staticHeaders: entry.staticHeaders ?? {},
    protocol: entry.protocol,
    config: entry.config ?? {},
    port: prior?.port ?? entry.port,
  };
  await ensureListener(id, next);
  persistRegistry();
  return mcpProxyUrl(id);
}

export function removeMcpProxyEntry(id) {
  const cur = running.get(id);
  if (!cur) return;
  running.delete(id);
  try {
    cur.server.close();
  } catch {
    /* ignore */
  }
  persistRegistry();
}

/** Load persisted entries and (re)bind their listeners. Idempotent. */
export async function startMcpProxy(options = {}) {
  const configuredRegistryFile = String(options.registryFilePath ?? "").trim();
  if (configuredRegistryFile) mcpProxyRegistryFilePath = configuredRegistryFile;
  if (started) return { ok: true };
  migrateLegacyRegistry(Array.isArray(options.legacyRegistryFilePaths)
    ? options.legacyRegistryFilePaths
    : []);
  started = true;
  const saved = loadRegistry();
  for (const [id, entry] of Object.entries(saved)) {
    if (!entry?.upstreamUrl || !isSupportedProtocol(entry.protocol)) continue;
    try {
      await ensureListener(id, entry);
    } catch (err) {
      console.warn(`[mcp-proxy] rebind '${id}' failed: ${err?.message || err}`);
    }
  }
  if (running.size) console.log(`[mcp-proxy] restored ${running.size} MCP signing listener(s)`);
  return { ok: true };
}

export async function stopMcpProxy() {
  const servers = [...running.values()].map((r) => r.server);
  running.clear();
  started = false;
  await Promise.all(
    servers.map((s) => new Promise((resolve) => s.close(() => resolve()))),
  );
}
