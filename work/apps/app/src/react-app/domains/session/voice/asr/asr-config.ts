/**
 * ASR (speech recognition) configuration — persisted per-account via the scoped
 * MobileWork store. The WebSocket endpoint is operator-configurable because the
 * server address is expected to change over time (per asrapi.docx).
 */
import { readScoped, writeScoped } from "@/react-app/domains/auth/mobilework-client";

/** Default ASR WebSocket endpoint (asrapi.docx). Override in 设置 → 系统设置. */
export const DEFAULT_ASR_WS_URL = "ws://112.86.247.241:10005";

const ASR_WS_URL_KEY = "asr/websocket-url";
const ASR_CONTINUOUS_DEFAULT_KEY = "asr/continuous-default";

export type AsrConfig = {
  /** WebSocket endpoint, e.g. ws://host:port. Empty string ⇒ treated as unconfigured. */
  wsUrl: string;
  /** Whether 连续聆听 (hands-free) starts enabled. */
  continuousDefault: boolean;
};

/** Read the ASR config for an account, falling back to defaults. */
export async function readAsrConfig(accountId: string): Promise<AsrConfig> {
  const [wsUrl, continuousDefault] = await Promise.all([
    readScoped<string>(accountId, ASR_WS_URL_KEY, DEFAULT_ASR_WS_URL),
    readScoped<boolean>(accountId, ASR_CONTINUOUS_DEFAULT_KEY, false),
  ]);
  return { wsUrl: (wsUrl ?? "").trim(), continuousDefault: Boolean(continuousDefault) };
}

export async function writeAsrWsUrl(accountId: string, wsUrl: string): Promise<void> {
  await writeScoped(accountId, ASR_WS_URL_KEY, wsUrl.trim());
}

export async function writeAsrContinuousDefault(accountId: string, value: boolean): Promise<void> {
  await writeScoped(accountId, ASR_CONTINUOUS_DEFAULT_KEY, value);
}

/** A WebSocket URL is usable when it has a ws:// or wss:// scheme and a host. */
export function isAsrConfigured(wsUrl: string): boolean {
  const v = (wsUrl ?? "").trim();
  if (!/^wss?:\/\//i.test(v)) return false;
  try {
    const u = new URL(v);
    return Boolean(u.hostname);
  } catch {
    return false;
  }
}
