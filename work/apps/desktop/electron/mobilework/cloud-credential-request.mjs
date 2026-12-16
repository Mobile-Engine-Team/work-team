// 桌面搜索、VL 与 MAF 共用的云端配置协议；重试和身份生命周期由调用方管理。
// 与 mobilework-auth/providers/remote-config.ts 的 Skill 授权协议保持一致；
// 后者还负责变量注册表和 PID 派生，暂不合并其领域逻辑。
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_VALUE_BYTES = 64 * 1024;
const DETERMINISTIC_HTTP = new Set([401, 403, 404]);

/**
 * @param {{
 *   fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
 *   newRequestId: () => string,
 *   decrypt: (token: string, requestId: string, data: unknown) => Record<string, unknown>,
 * }} deps
 * @param {{ token: string, url: string, moduleName: string, configKeys: readonly string[], optionalConfigKeys?: readonly string[], signal?: AbortSignal }} input
 * @returns {Promise<{ values?: Record<string, string>, retryable?: boolean }>}
 */
export async function requestCloudCredentials(deps, { token, url, moduleName, configKeys, optionalConfigKeys = [], signal: callerSignal }) {
  const requestId = deps.newRequestId();
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  let response;
  try {
    signal.throwIfAborted();
    response = await deps.fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ token, requestId, configType: "skill", moduleName, configKey: configKeys }),
      signal, redirect: "error", cache: "no-store", credentials: "omit",
    });
    signal.throwIfAborted();
  } catch { return { retryable: true }; }
  if (!response.ok || response.redirected) return { retryable: !DETERMINISTIC_HTTP.has(response.status) };
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) return { retryable: false };
  let text;
  try { text = await response.text(); signal.throwIfAborted(); }
  catch { return { retryable: true }; }
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) return { retryable: false };
  let body;
  try { body = JSON.parse(text); }
  catch { return { retryable: true }; }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { retryable: true };
  const code = Reflect.get(body, "code");
  if (DETERMINISTIC_HTTP.has(code)) return { retryable: false };
  if (code !== 200) return { retryable: true };
  let config;
  try { config = deps.decrypt(token, requestId, Reflect.get(body, "data")); }
  catch { return { retryable: true }; }
  const actual = Object.keys(config);
  if (actual.some(key => !configKeys.includes(key))
    || configKeys.some(key => !optionalConfigKeys.includes(key) && !actual.includes(key))) return { retryable: true };
  /** @type {Record<string, string>} */
  const values = {};
  for (const name of configKeys) {
    const value = config[name];
    if (optionalConfigKeys.includes(name) && (value == null || value === "")) continue;
    if (typeof value !== "string" || !value || value !== value.trim()
      || value.includes("\0") || Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) return { retryable: true };
    values[name] = value;
  }
  return { values };
}
