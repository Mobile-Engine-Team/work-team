import { assertExecutionIdentityCurrent, acceptRuntimeConnectionSnapshot, getRuntimeConnectionSnapshot, getIdentitySnapshot, type ScopedRequestOptions } from "@/app/lib/execution-identity";
import {
  isLoopbackOpenworkServerUrl,
  normalizeOpenworkServerUrl,
  readOpenworkServerSettings,
} from "../../app/lib/openwork-server";
import { withTimeout } from "../../app/lib/with-timeout";
import { openworkServerInfo, type OpenworkServerInfo } from "../../app/lib/desktop";
import { isDesktopRuntime } from "../../app/utils";
import { resolveLocalServerToken } from "@/app/lib/local-server-token";

export type OpenworkConnectionSource = "desktop-runtime" | "stored-settings" | "empty";

export type ResolvedOpenworkConnection = {
  normalizedBaseUrl: string;
  resolvedToken: string;
  resolvedHostToken: string;
  hostInfo: OpenworkServerInfo | null;
  source: OpenworkConnectionSource;
};

function hasUsableConnection(url: string, token: string) {
  return url.trim().length > 0 && token.trim().length > 0;
}

/**
 * Resolve the OpenWork server connection for routes that consume the server API.
 *
 * Local desktop-hosted servers expose ephemeral loopback ports and freshly
 * minted tokens on every boot, so live runtime info is the source of truth
 * there. Stored settings remain the fallback for remote/manual server
 * connections and for desktop cases where the runtime bridge is unavailable.
 */
/**
 * 探测某个 token 是否仍被服务端接受。仅用于「owner token 是否该回落到 client token」的判断,
 * 故只在明确 401/403 时判为不可用;网络错误一律视为可用,避免把好 token 误判成坏的、
 * 在服务尚未就绪的窗口里做出错误回落。
 */
async function isTokenAccepted(baseUrl: string, token: string): Promise<boolean> {
  if (!baseUrl || !token) return false;
  try {
    // 硬超时:server 端口已监听但 handler 被引擎冷启动阻塞时,裸 fetch 会永不
    // settle,把整个启动流程卡死在遮罩上。超时与网络错误同语义 —— 视为可用,
    // 避免在服务未就绪的窗口里把好 token 误判成坏的。
    const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/workspaces`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    return response.status !== 401 && response.status !== 403;
  } catch {
    return true;
  }
}

export async function resolveOpenworkConnection(options?: ScopedRequestOptions): Promise<ResolvedOpenworkConnection> {
  const identity = options?.expectedIdentity ?? (isDesktopRuntime() ? getIdentitySnapshot().identity : null);
  const assertCurrent = () => { if (identity) assertExecutionIdentityCurrent(identity); };
  assertCurrent();
  let staleDesktopRuntimeBaseUrl = "";

  if (isDesktopRuntime()) {
    try {
      // 硬超时:handler 正常是内存快照、瞬时返回;超时只会在主进程被引擎
      // 冷启动拖住时触发,此时按「无可用桌面运行时」回落到 stored settings。
      const info = await withTimeout(openworkServerInfo(), 10_000, "openworkServerInfo") as OpenworkServerInfo;
      assertCurrent();
      acceptRuntimeConnectionSnapshot(info);
      const normalizedBaseUrl =
        normalizeOpenworkServerUrl(info.baseUrl ?? info.connectUrl ?? info.lanUrl ?? info.mdnsUrl ?? "") ??
        "";
      const ownerToken = info.ownerToken?.trim() ?? "";
      const clientToken = info.clientToken?.trim() ?? "";
      // owner token 优先,但**不盲信**:它若被服务端拒绝(重装/迁移后 token 库重建,
      // 而桌面状态里仍留着旧 token),整个 App 会因全部请求 401 而卡死在启动页。
      // client token 在那种场景下通常仍然有效,故做一次探测并回落。
      const preferredToken = resolveLocalServerToken(info);
      const resolvedToken = ownerToken && !await isTokenAccepted(normalizedBaseUrl, ownerToken)
        ? (clientToken || preferredToken)
        : preferredToken;
      assertCurrent();
      if (info.serverConnectionRevision !== getRuntimeConnectionSnapshot().serverRevision) {
        throw new Error("服务连接已经更新");
      }
      if (info.running === true && hasUsableConnection(normalizedBaseUrl, resolvedToken)) {
        return {
          normalizedBaseUrl,
          resolvedToken,
          resolvedHostToken: info.hostToken?.trim() || "",
          hostInfo: info,
          source: "desktop-runtime",
        };
      }
      staleDesktopRuntimeBaseUrl = normalizedBaseUrl;
    } catch {
      assertCurrent();
      // Fall through to stored settings for remote/manual connections.
    }
  }

  assertCurrent();
  const settings = readOpenworkServerSettings();
  const normalizedBaseUrl = normalizeOpenworkServerUrl(settings.urlOverride ?? "") ?? "";
  const resolvedToken = settings.token?.trim() ?? "";
  const resolvedHostToken =
    normalizedBaseUrl && isLoopbackOpenworkServerUrl(normalizedBaseUrl)
      ? settings.hostToken?.trim() ?? ""
      : "";
  const storedConnectionIsLoopbackDesktopRuntime = Boolean(
    isDesktopRuntime() &&
      normalizedBaseUrl &&
      isLoopbackOpenworkServerUrl(normalizedBaseUrl),
  );
  const storedConnectionIsStaleDesktopRuntime = Boolean(
    isDesktopRuntime() &&
      staleDesktopRuntimeBaseUrl &&
      normalizedBaseUrl === staleDesktopRuntimeBaseUrl,
  );
  const source =
    !storedConnectionIsLoopbackDesktopRuntime &&
    !storedConnectionIsStaleDesktopRuntime &&
    hasUsableConnection(normalizedBaseUrl, resolvedToken)
      ? "stored-settings"
      : "empty";

  return {
    normalizedBaseUrl: source === "empty" ? "" : normalizedBaseUrl,
    resolvedToken: source === "empty" ? "" : resolvedToken,
    resolvedHostToken: source === "empty" ? "" : resolvedHostToken,
    hostInfo: null,
    source,
  };
}
