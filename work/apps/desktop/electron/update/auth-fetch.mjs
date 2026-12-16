// 更新链路请求的鉴权注入：所有更新接口都以登录身份发出 ——
// `Authorization: Bearer <OIDC access token>`。
//
// 为什么包在 fetchImpl 这一层：更新链路对外的每一个请求都经注入的 fetchImpl 发出
// （cloud-client 的 check-update / download/report、coordinator 的下载前 HEAD 探测、
// downloader 的 Range 下载），在这一层收口即「一处生效、四类请求全覆盖」，update/
// 各模块继续保持不感知登录态；后续新增的更新请求只要沿用同一个 fetchImpl 就自带身份。
//
// 边界与 identity.mjs 同款：不 import electron / store / oidc，token 由装配层注入
// resolver —— main.mjs 传的是 oidc.mjs#resolveOidcAccessToken（逐请求校验，令牌失效
// 即登出），与模型网关 setGatewayTokenResolver 同一套口径，不下发固定 token。
//
// 降级语义：token 解析失败或解析为空（未登录）时按匿名发送，只记日志不抛错。更新链路
// 不该因为拿不到 token 而不可用，是否拒绝匿名请求由服务端决定（自动检查本身已由
// main.mjs 的登录门禁拦住，手动检查未登录时会以空 token 发出）。

import { tracedFetch } from "../mobilework/traced-fetch.mjs";

/** 鉴权头名（OTA 侧若另有约定，改这一处；scheme 固定 Bearer）。 */
export const UPDATE_AUTH_HEADER_NAME = "Authorization";

/**
 * @typedef {object} AuthorizedFetchOptions
 * @property {typeof fetch} [fetchImpl] 被包装的真实 fetch（缺省全局 fetch）。
 * @property {() => Promise<string | null | undefined>} resolveAccessToken
 *   逐请求解析 access token；空串/null 视为未登录，不带鉴权头发送。
 * @property {string} [headerName] 鉴权头名（缺省 UPDATE_AUTH_HEADER_NAME）。
 * @property {(message: string) => void} [log] 解析失败时的告警出口（不抛出，故必须可观测）。
 */

/**
 * 更新链路的 span 操作名：按 URL path 区分 check-update / download/report /
 * 下载前 HEAD 探测 / 安装包下载（一次包装覆盖四类请求，见文件头）。
 */
function describeUpdateOperation(url, init) {
  let pathname = "";
  try {
    pathname = new URL(String(url)).pathname;
  } catch {
    pathname = "";
  }
  if (pathname.includes("/check-update")) return "check_update";
  if (pathname.includes("/download/report")) return "download_report";
  if (String(init?.method ?? "").toUpperCase() === "HEAD") return "download_probe";
  return "download";
}

/**
 * 逐请求解析 token 并注入 Bearer 头的 fetch。解析失败按匿名放行（fail-open），
 * 但留下日志，避免「以为带了身份、实际是匿名」变成不可诊断的静默。
 * @param {() => Promise<string | null | undefined>} resolveAccessToken
 * @param {(message: string) => void} log
 * @returns {Promise<string>}
 */
async function resolveBearerToken(resolveAccessToken, log) {
  try {
    const token = await resolveAccessToken();
    return typeof token === "string" ? token.trim() : "";
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    log(`update auth: resolve access token failed, request sent anonymously (${detail})`);
    return "";
  }
}

/**
 * 包装 fetch，使更新链路的每个请求都带上 `Authorization: Bearer <access token>`。
 *
 * 逐请求解析而非启动时取一次：token 会随登录/刷新变化，且下载可能跨多个请求，
 * 一次解析会把过期 token 带进后续请求。
 *
 * @param {AuthorizedFetchOptions} options
 * @returns {typeof fetch}
 */
export function createAuthorizedFetch({
  fetchImpl = globalThis.fetch,
  resolveAccessToken,
  headerName = UPDATE_AUTH_HEADER_NAME,
  log = () => {},
}) {
  if (typeof resolveAccessToken !== "function") {
    throw new Error("createAuthorizedFetch: resolveAccessToken is required");
  }
  return async function authorizedFetch(url, init) {
    const token = await resolveBearerToken(resolveAccessToken, log);
    // 用 Headers 归一化：调用方传对象 / Headers / 数组三种写法都保留原有头部
    // （下载断点续传的 Range、POST 的 content-type 不得被覆盖掉）。
    const headers = new Headers(init?.headers ?? {});
    if (token) headers.set(headerName, `Bearer ${token}`);
    return tracedFetch(fetchImpl, url, { ...init, headers }, {
      egressClass: "ota",
      operation: describeUpdateOperation(url, init),
    });
  };
}
