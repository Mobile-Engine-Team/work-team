// 主进程侧的 URL 判定集合。协议白名单是“交给操作系统打开”的唯一闸门：
// 序号 61 之前主窗口 window.open 在这里只排除 inert 协议（about/blob/data/
// javascript），file:/smb:/openwork:/任意自定义协议都会被 shell.openExternal
// 交给系统注册的处理器（Electron 安全清单第 15 条），因此改为显式白名单。

/** 允许由主进程交给操作系统打开的外链协议（内网门户/UAT 仍是 http，必须保留）。 */
const EXTERNAL_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
/** 浏览器标签页承载不可信网页，只允许显式支持的外开协议。 */
const BROWSER_TAB_EXTERNAL_PROTOCOLS = new Set(["mailto:"]);
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "[::1]", "::1", "localhost"]);

export function isHttpUrl(url) {
  const raw = typeof url === "string" ? url.trim() : "";
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeHttpBrowserUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!/^https?:\/\//i.test(raw)) {
    throw new TypeError("Target navigation URL must be an absolute HTTP or HTTPS URL.");
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  } catch {
    // Fall through to the shared protocol error below.
  }
  throw new TypeError("Target navigation URL must be an absolute HTTP or HTTPS URL.");
}

/**
 * 主进程“把 URL 交给操作系统打开”的白名单：仅 http:/https:/mailto: 绝对 URL。
 *
 * 调用方分级（不要放宽，也不要为某一方复制近似实现）：
 * - 主窗口 window.open（security/shell-recovery.mjs）与壳 IPC
 *   mobilework:shell:openExternal（main.mjs）：本函数；
 * - 浏览器标签页承载不可信网页（browser-panel.mjs）：只允许 mailto:
 *   （shouldOpenBrowserTabTargetExternally），http(s) 留在内置浏览器；
 * - 受信主进程流程（account:openExternal / feedback / OIDC）：URL 必须由
 *   electron/mobilework/endpoints.mjs 的 SSOT 派生，不得接收渲染层任意值；
 *   账号外链另由 isTrustedAccountExternalUrl() 做 origin allowlist，本函数只作
 *   最后一道兜底。
 *
 * 拒绝 file:/smb:/openwork:/tel: 等自定义协议：file: 可拉起本机应用、smb: 会
 * 触发系统挂载并可能泄露凭据、自定义协议会拉起第三方注册的处理器。
 */
export function isAllowedExternalUrl(url) {
  if (typeof url !== "string") return false;
  const raw = url.trim();
  if (!raw) return false;
  // WHATWG URL 解析会剥离制表符与换行；含 CR/LF 的原文直接拒绝，避免 mailto 头
  // 注入，也避免把本应拒绝的串“规范化”成可放行的 URL。
  if (/[\r\n]/u.test(raw)) return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (!EXTERNAL_LINK_PROTOCOLS.has(parsed.protocol)) return false;
  if (parsed.protocol === "mailto:") {
    return parsed.pathname.length > 0 || parsed.search.length > 0;
  }
  return parsed.hostname.length > 0;
}

export function shouldOpenBrowserTabTargetExternally(url) {
  if (typeof url !== "string" || !url.trim()) return false;
  try {
    return BROWSER_TAB_EXTERNAL_PROTOCOLS.has(new URL(url).protocol.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * 主窗口是否可以把 window.open 目标留在 Electron 子窗口里打开。
 *
 * 只保留 loopback http(s)（dev server / 本地预览等壳内本地页面）；file: 不再
 * 视为本地窗口目标——本地文件不能借壳进程的新窗口打开（序号 61）。
 */
export function isLocalWindowOpenTarget(url) {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}
