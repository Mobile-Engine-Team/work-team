/**
 * ui-control 桥的发现与调用。引擎进程内的插件经此打到 Electron 主进程（主进程在
 * whenReady 时把 baseUrl + token 写进 `openwork-ui-control.json`，并把路径通过
 * `MOBILEWORK_UI_CONTROL_DISCOVERY` 传给子进程链：server → managed opencode → plugin）。
 *
 * 抽成共享模块的原因：发现路径顺序、Bearer 头、401/403 后作废缓存这三件事是同一个
 * 事实，多个插件各写一份必然漂移（开发规范 §3）。
 *
 * 缓存是进程内的：桥地址每次主进程重启都会变（端口 0 随机），2 秒 TTL 让插件在应用
 * 重启后很快自愈，又不必每次调用都读盘。
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveElectronUserDataDir } from "@openwork/mobilework-paths";

export type UiBridge = {
  baseUrl: string;
  token: string;
};

export type UiBridgeRequestOptions = {
  method?: string;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 额外请求头（如引擎→主进程的 W3C traceparent）；Authorization 之外按需附加。 */
  headers?: Record<string, string>;
};

const BRIDGE_CACHE_MS = 2_000;
const BRIDGE_TIMEOUT_MS = 5_000;

let cachedBridge: UiBridge | null = null;
let cachedBridgeAt = 0;

function uiControlDiscoveryPaths(): string[] {
  return [
    process.env.MOBILEWORK_UI_CONTROL_DISCOVERY?.trim(),
    join(resolveElectronUserDataDir(process.env), "openwork-ui-control.json"),
    join(resolveElectronUserDataDir(process.env, { dev: true }), "openwork-ui-control.json"),
  ].filter((path): path is string => Boolean(path));
}

export async function discoverUiBridge(): Promise<UiBridge | null> {
  if (cachedBridge && Date.now() - cachedBridgeAt < BRIDGE_CACHE_MS) return cachedBridge;
  for (const candidate of uiControlDiscoveryPaths()) {
    try {
      const raw = await readFile(candidate, "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed.baseUrl === "string" && typeof parsed.token === "string") {
        cachedBridge = { baseUrl: parsed.baseUrl, token: parsed.token };
        cachedBridgeAt = Date.now();
        return cachedBridge;
      }
    } catch {
      // Try the next discovery path.
    }
  }
  return null;
}

/** 作废桥缓存：鉴权失败或连不上时调用，下一次请求重新读盘发现。 */
export function invalidateUiBridgeCache(): void {
  cachedBridge = null;
  cachedBridgeAt = 0;
}

export async function uiBridgeRequest(
  path: string,
  options: UiBridgeRequestOptions = {},
): Promise<unknown> {
  const bridge = await discoverUiBridge();
  if (!bridge) return { ok: false, error: "MobileWork UI bridge not available. The desktop app may not be running." };
  try {
    const response = await fetch(`${bridge.baseUrl}${path}`, {
      method: options.method || "GET",
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? BRIDGE_TIMEOUT_MS)])
        : AbortSignal.timeout(options.timeoutMs ?? BRIDGE_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers ?? {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    const text = await response.text();
    if (response.status === 401 || response.status === 403) {
      invalidateUiBridgeCache();
    }
    try {
      return JSON.parse(text);
    } catch {
      return { ok: false, error: text || `HTTP ${response.status}` };
    }
  } catch (error) {
    invalidateUiBridgeCache();
    return { ok: false, error: `UI bridge unreachable: ${error instanceof Error ? error.message : String(error)}` };
  }
}
