// OTA 安装包下载地址（manifest.downloadUrl）的主机白名单（单一事实来源）。
//
// 背景：downloadUrl 来自 check-update / getdownurl 的响应，属于不可信输入；不校验
// 主机时，能改写响应的一方可以把「下载安装包」变成「从任意主机拉取并交付可执行
// 文件」。本模块只做纯判定：允许集合由装配层传入（预设清单来自 env 文件，更新
// 接口自身的主机自动放行 —— 同源下载不需要额外配置），不读 env、不 import
// electron、不发请求。
//
// 口径：
//   - 只接受绝对 http(s) URL；其它协议与不可解析的串一律拒绝。
//   - 按 hostname 比较，大小写不敏感，域名末尾的点忽略（DNS 视为同一主机）。
//   - 条目可写 `host` 或 `host:port`：不写端口表示该主机的任意端口都允许
//     （环境内下载服务与接口常不在同一端口，如 :9070 与 :9080）；写了端口则必须
//     完全一致。不区分 http/https（协议与加密属于另一层策略）。
//   - 不支持通配符：`*.example.com` 这类条目视为非法并跳过 —— 宁可让配置错误在
//     日志里显形，也不引入「看起来匹配了、实际没匹配」的推断。
//   - 允许集合为空 = 拒绝全部下载地址（fail-closed），不会回落到「不校验」。

/** 预设下载主机白名单的 env 键（逗号分隔；条目为 host 或 host[:port]）。 */
export const UPDATE_DOWNLOAD_HOSTS_ENV = "MOBILEWORK_UPDATE_DOWNLOAD_HOSTS";

/** 拒绝理由（coordinator 写入 view.error.failReason 的 reason 部分）。 */
export const DOWNLOAD_URL_POLICY_REASONS = Object.freeze({
  INVALID_URL: "invalid-download-url",
  HOST_NOT_ALLOWED: "download-host-not-allowed",
});

/**
 * 逗号分隔的配置值 → 条目字符串数组（只做切分与去空白；合法性在解析条目时判定）。
 * @param {unknown} value
 * @returns {string[]}
 */
export function parseDownloadHosts(value) {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** hostname 归一：小写并去掉末尾的点（`example.com.` 与 `example.com` 是同一主机）。 */
function normalizeHostname(hostname) {
  return hostname.toLowerCase().replace(/\.+$/, "");
}

/**
 * 解析一条白名单条目（`host` / `host:port` / 完整 http(s) origin）。
 * 非法条目返回 null（调用方跳过并记日志）。
 * @param {unknown} raw
 * @returns {{ host: string, port: string } | null}
 */
export function parseDownloadHostEntry(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.length === 0) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // 条目只表达主机（可带端口），带路径/查询/凭证的写法说明配置写错了。
  if (url.username || url.password) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.search || url.hash) return null;
  const host = normalizeHostname(url.hostname);
  if (host.length === 0 || host.includes("*")) return null;
  return { host, port: url.port };
}

/**
 * 解析一个下载地址的主机；非绝对 http(s) URL 返回 null。
 * 凭证信息（`user@`）不参与判定，hostname 仍是真实目标主机。
 * @param {unknown} raw
 * @returns {{ host: string, port: string } | null}
 */
export function downloadHostEntryFromUrl(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.length === 0) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = normalizeHostname(url.hostname);
  if (host.length === 0) return null;
  return { host, port: url.port };
}

/** 条目 → 可读文本（日志与拒绝理由用）。 */
export function formatHostEntry(entry) {
  return entry.port ? `${entry.host}:${entry.port}` : entry.host;
}

/**
 * 构造允许集合：更新接口自身的主机（同源下载）+ 预设清单。
 * 非法条目被跳过（由装配层把生效集合写进日志）。
 * @param {{ endpointUrls?: readonly (string | null | undefined)[], hosts?: readonly string[] }} options
 * @returns {{ host: string, port: string }[]}
 */
export function createDownloadHostAllowlist({ endpointUrls = [], hosts = [] } = {}) {
  /** @type {Map<string, { host: string, port: string }>} */
  const entries = new Map();
  for (const url of endpointUrls) {
    const entry = downloadHostEntryFromUrl(url);
    if (entry) entries.set(`${entry.host}:${entry.port}`, entry);
  }
  for (const host of hosts) {
    const entry = parseDownloadHostEntry(host);
    if (entry) entries.set(`${entry.host}:${entry.port}`, entry);
  }
  return [...entries.values()];
}

/** 允许集合是否覆盖目标主机（条目未写端口时不限端口）。 */
function hostEntryAllowed(allowlist, target) {
  return allowlist.some(
    (entry) => entry.host === target.host && (entry.port.length === 0 || entry.port === target.port),
  );
}

/**
 * 交付策略判定：manifest 的 downloadUrl 是否允许下载。
 * @param {unknown} downloadUrl
 * @param {{ host: string, port: string }[]} allowlist
 * @returns {{ ok: boolean, reason: string | null, detail: string | null }}
 */
export function evaluateDownloadUrlPolicy(downloadUrl, allowlist) {
  const target = downloadHostEntryFromUrl(downloadUrl);
  if (!target) {
    return {
      ok: false,
      reason: DOWNLOAD_URL_POLICY_REASONS.INVALID_URL,
      detail: `download url is not an absolute http(s) URL: ${JSON.stringify(downloadUrl ?? null)}`,
    };
  }
  if (!hostEntryAllowed(allowlist, target)) {
    const allowed = allowlist.map(formatHostEntry);
    return {
      ok: false,
      reason: DOWNLOAD_URL_POLICY_REASONS.HOST_NOT_ALLOWED,
      detail: `download host ${formatHostEntry(target)} is not in the allowlist ${JSON.stringify(allowed)}`,
    };
  }
  return { ok: true, reason: null, detail: null };
}
