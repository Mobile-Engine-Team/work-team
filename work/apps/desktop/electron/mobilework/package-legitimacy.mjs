// 安装包合法性校验 — 登录收尾阶段校验当前安装包版本号是否在云端可见版本
// 列表中。默认 fail-closed：只有「接口 code=0 且列表包含当前版本号」才放行。
//
// 调用时机：finalizeWithAccessToken 中 fetchMwUserInfo 返回后、buildSession 之前。
// 版本号来源：resolveUpdateIdentity（build-info.json 的 SSOT 读取入口）。
// 云端接口：POST /ota/management/api/v1/webversion/available（文档路径
// /management/api/v1/webversion/available，经网关 /ota 前缀路由），请求体
// { versionName }，返回 ≥ 请求版本的已发布包列表；契约虽含
// osPlatform/osArch/packageType/releaseType，本校验只比 versionName。
// versionName 用字符串严格相等判定：服务端发布录入与客户端 build-info 同体系
// （MW-Vx.y.z），零填充等格式差视为不同版本。
//
// 失败口径（默认 fail-closed，任何拿不到明确结论的情况都阻断登录）：
// - 列表中没有当前版本号（含 data=[]）→ authPackageBlocked（版本确实不在列表）；
// - 版本标识读取失败、接口地址未配置、超时/网络错误、非 2xx、响应结构异常、
//   服务端业务错误（code ≠ 0）→ authPackageCheckUnavailable（压根没校验成功）。
// 内测用户（/gm/user/mw/info 返回 beta === true）在调用点跳过本校验。
//
// 调试开关：PACKAGE_LEGITIMACY_ENFORCE 常量改为 false 时上述所有阻断都改为放行，
// 仅用于本地联调（例如 OTA 服务未起或版本未登记）；改完需重新构建/重启。

import { resolveUpdateIdentity } from "../update/identity.mjs";
import { availableVersionsUrl } from "./endpoints.mjs";
import { summarizeError, tracedRequestIntranet } from "./traced-fetch.mjs";
import { logger } from "./logger.mjs";

/** 校验结论对应的错误身份（渲染层 registry 与 i18n 文案按这两个 id 取）。 */
export const PACKAGE_LEGITIMACY_ERROR_ID = Object.freeze({
  blocked: "authPackageBlocked",
  unavailable: "authPackageCheckUnavailable",
});

/**
 * 强制断开的调试开关：true 强制阻断（默认），false 关闭阻断（见文件头）。
 * 直接改这里，不读环境变量。
 */
export const PACKAGE_LEGITIMACY_ENFORCE = true; //设置版本检测接口是否强制阻断登录

/** 版本列表接口的请求超时：fail-closed 之后用户要等错误提示，不能无限挂住；
 * 三分钟是给云端慢响应留的余量（实测网关超时回 502 用了约 129 秒，1 分钟会误判为不可用）。 */
const REQUEST_TIMEOUT_MS = 180_000; //设置获取版本列表接口超时时间

/** 日志里记录响应正文的截断上限：足够看清服务端 message，又不会把整份版本列表刷屏。 */
const RESPONSE_BODY_LOG_LIMIT = 500;

/** 截断响应正文供日志使用（保持原文，便于区分「没回」与「回了非预期内容」）。 */
function responseExcerpt(text) {
  const value = String(text ?? "");
  return value.length > RESPONSE_BODY_LOG_LIMIT ? `${value.slice(0, RESPONSE_BODY_LOG_LIMIT)}…` : value;
}

/**
 * 取响应正文里的服务端 message（非 JSON 或缺字段返回空串）。
 * @param {string} responseText
 * @returns {string}
 */
function serverMessageOf(responseText) {
  try {
    const parsed = JSON.parse(responseText);
    return typeof parsed?.message === "string" ? parsed.message.trim() : "";
  } catch {
    return "";
  }
}

/** 拿不到服务端原文时的用户可见兜底：登录页第二行直接展示 error 原文。 */
const UNAVAILABLE_FALLBACK_MESSAGE = "版本校验服务暂不可用，请稍后重试";

/**
 * 是否强制阻断登录（默认是）。取值完全由 PACKAGE_LEGITIMACY_ENFORCE 常量决定，
 * 不读环境变量。
 *
 * @returns {boolean} true 表示校验未通过时阻断登录。
 */
export function isPackageLegitimacyEnforced() {
  return PACKAGE_LEGITIMACY_ENFORCE;
}

/**
 * 安装包合法性校验结果。errorId / error 仅在 ok=false 时存在（可选字段表达，
 * JSDoc 的 ok: true 字面量无法构成可收窄的判别联合）。
 * @typedef {{ ok: boolean, errorId?: string, error?: string }} PackageLegitimacyResult
 */

/**
 * 测试注入点。
 * @typedef {{
 *   resolveIdentity?: () => Promise<{ productVersion: string }>,
 *   resolveUrl?: () => string | null,
 *   fetchHandler?: (url: string, init?: RequestInit) => Promise<Response>,
 *   isEnforced?: () => boolean,
 * }} PackageLegitimacyOptions
 */

/**
 * 安装包合法性校验。
 *
 * @param {string} accessToken — 登录取得的 OIDC access token（接口要求 Bearer 鉴权）
 * @param {PackageLegitimacyOptions} [options]
 * @returns {Promise<PackageLegitimacyResult>}
 */
export async function verifyPackageLegitimacy(accessToken, options = {}) {
  const resolveIdentity = options.resolveIdentity ?? resolveUpdateIdentity;
  const resolveUrl = options.resolveUrl ?? availableVersionsUrl;
  const isEnforced = options.isEnforced ?? isPackageLegitimacyEnforced;
  const fetchHandler =
    options.fetchHandler ??
    ((url, init) => tracedRequestIntranet(url, init, { egressClass: "ota", operation: "version_available" }));

  const startedAt = Date.now();

  /**
   * 统一出口：有明确结论（版本不在列表）时用 authPackageBlocked，无法得出结论时
   * 用 authPackageCheckUnavailable；调试开关关闭时两者都放行。
   *
   * @param {string} errorId
   * @param {string} reason
   * @param {Record<string, unknown>} [details]
   * @param {string} [error]
   * @returns {PackageLegitimacyResult}
   */
  const conclude = (errorId, reason, details = {}, error) => {
    const payload = { errorId, reason, durationMs: Date.now() - startedAt, ...details };
    if (!isEnforced()) {
      logger.warn("[package-legitimacy] 校验未通过，已按调试开关放行", payload);
      return { ok: true };
    }
    logger.warn("[package-legitimacy] 校验未通过，阻断登录", payload);
    return { ok: false, errorId, error };
  };

  let identity;
  try {
    identity = await resolveIdentity();
  } catch (error) {
    return conclude(
      PACKAGE_LEGITIMACY_ERROR_ID.unavailable,
      "identity-unresolved",
      { errorMessage: summarizeError(error) },
      UNAVAILABLE_FALLBACK_MESSAGE,
    );
  }

  const url = resolveUrl();
  if (!url) {
    return conclude(
      PACKAGE_LEGITIMACY_ERROR_ID.unavailable,
      "endpoint-missing",
      {},
      UNAVAILABLE_FALLBACK_MESSAGE,
    );
  }

  const versionName = identity.productVersion;
  logger.info("[package-legitimacy] 开始校验", { versionName, url });

  let body;
  try {
    const res = await fetchHandler(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ versionName }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const responseText = await res.text();
    // 服务端到底回了什么：状态码 + 正文原文一律进日志，「没回」与「回了什么」
    // 必须能在日志里分开看（此前的超时只留下客户端错误，无法判断服务端行为）。
    logger.info("[package-legitimacy] 接口响应", {
      httpStatus: res.status,
      body: responseExcerpt(responseText),
    });
    if (!res.ok) {
      // 登录页第二行直接展示服务端原文（如网关 502 的「用户信息查询接口调用失败」），
      // 拿不到 message 时才回落到中文兜底。
      return conclude(
        PACKAGE_LEGITIMACY_ERROR_ID.unavailable,
        "http-status",
        {
          httpStatus: res.status,
          responseBody: responseExcerpt(responseText),
        },
        serverMessageOf(responseText) || `版本校验失败（HTTP ${res.status}）`,
      );
    }
    try {
      body = JSON.parse(responseText);
    } catch (error) {
      // 响应非 JSON 与网络错误都归为「无法判定」，但保留原文供排查。
      return conclude(
        PACKAGE_LEGITIMACY_ERROR_ID.unavailable,
        "request-failed",
        {
          httpStatus: res.status,
          responseBody: responseExcerpt(responseText),
          errorMessage: summarizeError(error),
        },
        serverMessageOf(responseText) || UNAVAILABLE_FALLBACK_MESSAGE,
      );
    }
  } catch (error) {
    // 超时（TimeoutError）与网络错误：服务端没有任何响应到达。
    return conclude(
      PACKAGE_LEGITIMACY_ERROR_ID.unavailable,
      "request-failed",
      {
        errorName: typeof error?.name === "string" ? error.name : undefined,
        errorMessage: summarizeError(error),
      },
      UNAVAILABLE_FALLBACK_MESSAGE,
    );
  }

  // code = 0 为成功；其余（含缺 token 的 code=1）都视为「无法判定」。
  if (body?.code !== 0 || !Array.isArray(body?.data)) {
    return conclude(
      PACKAGE_LEGITIMACY_ERROR_ID.unavailable,
      "invalid-response",
      {
        code: body?.code,
        message: body?.message,
        dataLength: Array.isArray(body?.data) ? body.data.length : null,
      },
      (typeof body?.message === "string" && body.message.trim())
        || `版本校验失败（code=${String(body?.code)}）`,
    );
  }

  const listed = body.data.some((item) => item?.versionName === versionName);
  if (!listed) {
    return conclude(
      PACKAGE_LEGITIMACY_ERROR_ID.blocked,
      "version-not-listed",
      { versionName, listedVersions: body.data.map((item) => item?.versionName) },
      `当前安装包版本 ${versionName} 不在云端可见版本列表中`,
    );
  }

  logger.info("[package-legitimacy] 校验通过", { versionName, durationMs: Date.now() - startedAt });
  return { ok: true };
}
