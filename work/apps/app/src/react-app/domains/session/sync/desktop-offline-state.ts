// 桌面端（Windows）离线状态已 per-entry 化：见 SyncEntry.desktopOffline。
// 这里只保留与实例无关的纯工具（key 构造、探活、平台判定）。
export function desktopRecoveryProgressKey(workspaceId: string, sessionId: string, messageId: string): string {
  return `${workspaceId}:${sessionId}:${messageId}`;
}

export async function probeDesktopInternetReachability(): Promise<boolean | null> {
  if (typeof window === "undefined") return null;
  if (window.__MOBILEWORK_ELECTRON__?.meta?.platform !== "windows") return null;
  const invoke = window.__MOBILEWORK_ELECTRON__?.invokeDesktop;
  if (!invoke) return null;
  try {
    const result = await invoke("internetNetworkCheck");
    if (!result || typeof result !== "object") return null;
    const reachable = Reflect.get(result, "reachable");
    return typeof reachable === "boolean" ? reachable : null;
  } catch {
    // The current desktop main process may predate this renderer bundle.
    return null;
  }
}

export function isWindowsDesktop(): boolean {
  return typeof window !== "undefined" && window.__MOBILEWORK_ELECTRON__?.meta?.platform === "windows";
}
