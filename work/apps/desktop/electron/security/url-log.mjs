// URL 日志脱敏:file:// 路径与非 http(s) 内容整体隐藏,http(s) 只留协议/host。
// 供 shell 导航审计(shell-recovery.mjs)与菜单浮层导航拒绝日志(browser-panel.mjs)共用。
export function sanitizedUrlForLog(rawUrl) {
  try {
    const url = new URL(String(rawUrl ?? ""));
    if (url.protocol === "file:") return "file:<local-path-redacted>";
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return `${url.protocol}<content-redacted>`;
    }
    const pathname = url.pathname === "/" ? "/" : "/<path-redacted>";
    return `${url.protocol}//${url.host}${pathname}`;
  } catch {
    return "<invalid-url>";
  }
}
