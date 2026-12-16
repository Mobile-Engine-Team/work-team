/**
 * 网络检测（SRS v1.1 4.2.7）：主进程一次快照，五项探测并发执行。
 *
 * 只做只读观测：读 hosts、读代理环境变量、发一次 HTTP 请求、建一次 TCP 连接、
 * 跑一次系统 ping。不修改任何网络配置，不上传结果。
 *
 * 这里只返回结构化事实（状态、观测值、排障原因），用户文案由渲染层按 i18n 组装。
 */
import { spawn } from "node:child_process";
import { resolve4 } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import net from "node:net";

import { cloudWebOrigin, gatewayOrigin, llmGatewayBaseUrl } from "./endpoints.mjs";

const CONNECT_TIMEOUT_MS = 3_000;
const SERVICE_TIMEOUT_MS = 3_000;
const PING_TIMEOUT_MS = 20_000;
const TCP_LATENCY_PASS_MS = 1_500;

const PASS = "pass";
const FAIL = "fail";
const SKIPPED = "skipped";

function elapsed(startedAt) {
  return Math.max(0, Date.now() - startedAt);
}

/** 注入的 env 优先于 process.env：测试与桌面主进程共用同一实现。 */
function envValue(key, env) {
  const value = env?.[key] ?? process.env[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 取 Node 错误上的 code（EAI_AGAIN 之类），没有就回退 message。
 * @param {unknown} error
 * @returns {string}
 */
function errorCode(error) {
  if (error && typeof error === "object" && "code" in error) return String(error.code);
  return error instanceof Error ? error.message : String(error);
}

/**
 * @typedef {{ endpoint: string, host: string, port: number, protocol: "http" | "https" }} ResolvedTarget
 * @typedef {{ kind: "none", address: null, host?: undefined, port?: undefined }
 *   | { kind: "http" | "https", address: string, host: string, port: number }} ProxyConfig
 */

/** @returns {ProxyConfig} */
function proxyConfig(env) {
  const raw = envValue("HTTPS_PROXY", env)
    || envValue("https_proxy", env)
    || envValue("HTTP_PROXY", env)
    || envValue("http_proxy", env)
    || envValue("ALL_PROXY", env)
    || envValue("all_proxy", env);
  if (!raw) return { kind: "none", address: null };
  try {
    const url = new URL(raw.includes("://") ? raw : `http://${raw}`);
    const address = `${url.hostname}:${Number(url.port || 80)}`;
    return {
      kind: url.protocol === "https:" ? "https" : "http",
      address,
      host: url.hostname,
      port: Number(url.port || 80),
    };
  } catch {
    return { kind: "none", address: null };
  }
}

/** 主机名白名单：字母数字、点、下划线、连字符、IPv6 冒号/百分号/方括号。 */
const SAFE_HOST = /^[A-Za-z0-9._:%[\]-]+$/;

/** @returns {ResolvedTarget} */
function targetOf(endpoint) {
  const url = new URL(endpoint);
  // 渲染层可传自定义模型 baseURL，但只接受 http/https；主机名还要挡空值与
  // 以 `-` 开头的形态（`ping` 会把 `-f` 这类参数当选项，形成参数注入）。
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("unsupported protocol");
  }
  if (!url.hostname || url.hostname.startsWith("-") || !SAFE_HOST.test(url.hostname)) {
    throw new Error("invalid host");
  }
  return {
    endpoint,
    host: url.hostname,
    port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
    protocol: url.protocol === "https:" ? "https" : "http",
  };
}

function resolveEndpoint(env, override) {
  const explicit = typeof override === "string" ? override.trim() : "";
  if (explicit) return explicit;
  return llmGatewayBaseUrl(env) ?? gatewayOrigin(env) ?? cloudWebOrigin(env) ?? "";
}

function hostsFileCandidates() {
  if (process.platform === "win32") {
    const root = process.env.SystemRoot ?? "C:\\Windows";
    return [`${root}\\System32\\drivers\\etc\\hosts`];
  }
  return ["/etc/hosts"];
}

function readHostsEntries(host) {
  for (const file of hostsFileCandidates()) {
    try {
      const text = readFileSync(file, "utf8");
      const entries = [];
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.replace(/#.*/, "").trim();
        if (!trimmed) continue;
        const [ip, ...names] = trimmed.split(/\s+/);
        if (names.includes(host)) entries.push(ip);
      }
      return entries;
    } catch {
      continue;
    }
  }
  return [];
}

function tcpProbe(host, port, timeoutMs = CONNECT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const socket = net.connect({ host, port });
    const finish = (ok, diagnostic) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve({ ok, diagnostic, durationMs: elapsed(startedAt) });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true, null));
    socket.once("timeout", () => finish(false, "timeout"));
    socket.once("error", (error) => finish(false, errorCode(error)));
  });
}

function httpProbe(url, timeoutMs = SERVICE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const requester = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = requester(url, { method: "GET", timeout: timeoutMs }, (res) => {
      res.resume();
      res.once("end", () => {
        const status = res.statusCode ?? 0;
        resolve({
          // 过渡口径：拿到任意 HTTP 响应即说明链路可达；5xx 才算服务失败。
          ok: status > 0 && status < 500,
          observed: status > 0 ? `HTTP ${status}` : null,
          diagnostic: status > 0 ? null : "empty-status",
          durationMs: elapsed(startedAt),
        });
      });
    });
    req.once("timeout", () => {
      req.destroy();
      resolve({ ok: false, observed: null, diagnostic: "timeout", durationMs: elapsed(startedAt) });
    });
    req.once("error", (error) => {
      resolve({ ok: false, observed: null, diagnostic: errorCode(error), durationMs: elapsed(startedAt) });
    });
    req.end();
  });
}

function pingArgs(host) {
  if (process.platform === "win32") return ["-n", "4", "-w", "1000", host];
  if (process.platform === "darwin") return ["-c", "4", "-W", "1000", host];
  return ["-c", "4", "-W", "2", host];
}

function parseLoss(output) {
  const english = output.match(/([\d.]+)%\s*packet loss/i);
  if (english) return Number(english[1]);
  const chinese = output.match(/([\d.]+)%\s*丢包/);
  if (chinese) return Number(chinese[1]);
  return null;
}

function runPing(host) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let output = "";
    const child = spawn("ping", pingArgs(host), { windowsHide: true });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ ok: false, skipped: true, observed: null, diagnostic: "timeout", durationMs: elapsed(startedAt) });
    }, PING_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk) => { output += chunk.toString(); });
    child.once("error", () => {
      clearTimeout(timer);
      resolve({ ok: false, skipped: true, observed: null, diagnostic: "unavailable", durationMs: elapsed(startedAt) });
    });
    child.once("close", () => {
      clearTimeout(timer);
      const loss = parseLoss(output);
      if (loss === null) {
        resolve({ ok: false, skipped: true, observed: null, diagnostic: "unavailable", durationMs: elapsed(startedAt) });
        return;
      }
      resolve({
        ok: loss === 0,
        skipped: false,
        observed: `${loss}%`,
        diagnostic: null,
        durationMs: elapsed(startedAt),
      });
    });
  });
}

function item(id, status, observed = null, durationMs = null, diagnostic = null) {
  return { id, status, observed, durationMs, diagnostic };
}

/** @returns {{ endpoint: string, host: string, port: number, protocol: "http" | "https", proxy: import("@openwork/types/network-diagnostics").NetworkCheckProxy }} */
function emptyTarget(endpoint, proxy) {
  return { endpoint, host: "", port: 0, protocol: "https", proxy };
}

/**
 * @param {{ env?: NodeJS.ProcessEnv, endpoint?: string | null }} options
 * @returns {Promise<import("@openwork/types/network-diagnostics").NetworkCheckReport>}
 */
export async function runNetworkDiagnostics(options = {}) {
  const env = options.env ?? process.env;
  const endpoint = resolveEndpoint(env, options.endpoint ?? null);
  const checkedAt = Date.now();
  const proxy = proxyConfig(env);
  /** @type {import("@openwork/types/network-diagnostics").NetworkCheckProxy} */
  const proxyTarget = proxy.kind === "none"
    ? { kind: "none", address: null }
    : { kind: proxy.kind, address: proxy.address };

  if (!endpoint) {
    return {
      checkedAt,
      overall: FAIL,
      target: emptyTarget("", proxyTarget),
      items: [
        item("proxy", SKIPPED, null, null, "endpoint-missing"),
        item("hosts", SKIPPED, null, null, "endpoint-missing"),
        item("service", SKIPPED, null, null, "endpoint-missing"),
        item("tcp", SKIPPED, null, null, "endpoint-missing"),
        item("packet-loss", SKIPPED, null, null, "endpoint-missing"),
      ],
    };
  }

  let target;
  try {
    target = targetOf(endpoint);
  } catch {
    return {
      checkedAt,
      overall: FAIL,
      target: emptyTarget(endpoint, proxyTarget),
      items: [item("service", FAIL, null, null, "invalid-endpoint")],
    };
  }

  const url = new URL(endpoint);

  const proxyCheck = (async () => {
    if (proxy.kind === "none") return item("proxy", PASS, null, null, null);
    const result = await tcpProbe(proxy.host, proxy.port);
    return item("proxy", result.ok ? PASS : FAIL, proxy.address, result.durationMs, result.diagnostic);
  })();

  const hostsCheck = (async () => {
    const startedAt = Date.now();
    const entries = readHostsEntries(target.host);
    if (entries.length === 0) {
      return item("hosts", PASS, "No explicit hosts entry", elapsed(startedAt), null);
    }
    // 必须用 resolve4（只查 DNS 服务器）而不是 lookup：lookup 本身就读 hosts，
    // 拿它比对永远不会出现「映射与 DNS 不一致」，这条检测就成了摆设。
    let addresses = null;
    try {
      addresses = await resolve4(target.host);
    } catch {
      addresses = null;
    }
    if (!addresses || addresses.length === 0) {
      // 只有 hosts 映射、取不到 DNS 记录：无法比对，但 hosts 本身就是解析来源，不判失败。
      return item("hosts", PASS, entries[0], elapsed(startedAt), "no-dns-record");
    }
    if (!addresses.includes(entries[0])) {
      return item("hosts", FAIL, entries[0], elapsed(startedAt), "hosts-conflict");
    }
    return item("hosts", PASS, entries[0], elapsed(startedAt), null);
  })();

  const serviceCheck = httpProbe(url).then((result) =>
    item("service", result.ok ? PASS : FAIL, result.observed, result.durationMs, result.diagnostic));

  const tcpCheck = tcpProbe(target.host, target.port).then((result) =>
    item(
      "tcp",
      result.ok && result.durationMs < TCP_LATENCY_PASS_MS ? PASS : FAIL,
      `${target.host}:${target.port}`,
      result.durationMs,
      result.diagnostic,
    ));

  const lossCheck = runPing(target.host).then((result) =>
    item(
      "packet-loss",
      result.skipped ? SKIPPED : result.ok ? PASS : FAIL,
      result.observed,
      result.durationMs,
      result.diagnostic,
    ));

  const items = await Promise.all([proxyCheck, hostsCheck, serviceCheck, tcpCheck, lossCheck]);
  const failed = items.some((entry) => entry.status === FAIL);

  return {
    checkedAt,
    overall: failed ? FAIL : PASS,
    target: {
      endpoint,
      host: target.host,
      port: target.port,
      protocol: target.protocol,
      proxy: proxyTarget,
    },
    items,
  };
}
