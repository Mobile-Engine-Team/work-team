// MobileWork SMS login engine — 手机号 + 短信验证码登录（rbacmgr 链路）。
//
// 与 OIDC 浏览器跳转登录并存的第二登录入口。两个 rbacmgr 接口都挂在
// OIDC_BASE_URL 之下（base 路径已含本环境 rbacmgr 网关前缀）：
//   POST /www/auth/getAuthCode      发码（含 tianai 滑块校验），200=已下发，4006=需要滑块
//   POST /www/auth/login/authCode   验证码登录，data={ token（自带 "Bearer " 前缀）, tokenHead, user }
//
// 复用说明：
//  - 登录收尾走 oidc.finalizeWithAccessToken（/gm/user/mw/info 双通道拉档案，
//    与 OIDC 登录同一段代码，短信响应里的 user 子集被忽略）；
//  - 登录结果经 oidc.emitLoginResult 交给 main.mjs 注册的统一出口
//    （finalizeLoginSession + queueOidcResult），渲染层消费路径与 OIDC 完全一致；
//  - 会话持久化（SM4）、10 分钟探活、登出全部复用，本模块零额外状态。

import { requestIntranet } from "./intranet-fetch.mjs";
import { tracedRequestIntranet } from "./traced-fetch.mjs";
import {
  emitLoginResult,
  finalizeWithAccessToken,
  getOidcBaseUrl,
  isTimeoutError,
  oidcClientVersion,
  OIDC_ERROR_ID,
  withLoginInProgress,
} from "./oidc.mjs";
import { normalizeSmsTokenToOidc } from "./oidc-pure.mjs";
import { logger } from "./logger.mjs";

/** 带 OTel 出站追踪的短信认证请求（开关关闭时等价 requestIntranet）。 */
function smsRequest(operation, url, init) {
  return tracedRequestIntranet(url, init, { egressClass: "yunxi", operation });
}


// 桌面端手机号登录（短信验证码 / SIM 快捷认证）共用的客户端 ID 和类型。
// 与 OIDC oauth2/token 的 clientId 是两套凭证；SIM 结果查询经确认复用此套。
export const SMS_CLIENT_ID = "858499690438881280";
export const SMS_CLIENT_TYPE = "MOBILEWORK";

const SMS_REQUEST_TIMEOUT_MS = 15_000;

/** 发码响应 envelope：200=短信已下发 / 4006=需要滑块（data 为新滑块图）。 */
export const SMS_AUTH_CODE = Object.freeze({
  ok: 200,
  sliderRequired: 4006,
});

/**
 * @param {string} errorId
 * @param {string} error
 * @returns {{ ok: false, errorId: string, error: string }}
 */
function smsFailure(errorId, error) {
  return { ok: false, errorId, error };
}

/** rbacmgr 短信登录接口地址；OIDC_BASE_URL 未配置时返回 null，由调用方明确报错。 */
export function getSmsAuthCodeUrl() {
  const baseUrl = getOidcBaseUrl();
  return baseUrl ? `${baseUrl}/www/auth/getAuthCode` : null;
}

/** rbacmgr 短信验证码登录接口地址；同上。 */
export function getSmsLoginUrl() {
  const baseUrl = getOidcBaseUrl();
  return baseUrl ? `${baseUrl}/www/auth/login/authCode` : null;
}

/**
 * 请求短信验证码（含 tianai 滑块校验）。
 *
 * 首次调用不带 ant/dog：200 表示后端未要求滑块、短信已下发；4006 返回滑块图。
 * 二次调用带 ant/dog：200 表示滑块通过且短信已下发；4006 表示校验未过并下发新图。
 *
 * @param {{ phone: string, ant?: string, dog?: object }} params
 * @returns {Promise<
 *   | { ok: true, code: 200, state: string }
 *   | { ok: true, code: 4006, slider: object }
 *   | { ok: false, errorId?: string, error: string }
 * >} state 为登录时必须携带的 once-key。
 */
export async function getSmsAuthCode({ phone, ant, dog }) {
  const url = getSmsAuthCodeUrl();
  if (!url) {
    logger.warn("[sms] getSmsAuthCode", { errorId: "configMissing", baseUrl: getOidcBaseUrl() });
    return smsFailure(OIDC_ERROR_ID.configMissing, "认证服务未配置，无法发送短信验证码");
  }
  const trimmedPhone = String(phone || "").trim();
  if (!trimmedPhone) {
    logger.warn("[sms] getSmsAuthCode", { errorId: "emptyPhone" });
    return smsFailure(OIDC_ERROR_ID.idpRejected, "手机号不能为空");
  }

  const body = { cat: trimmedPhone, bizType: "LOGIN" };
  if (ant) body.ant = ant;
  if (dog) body.dog = dog;

  // 脱敏：只打前 3 位 + 尾 4 位
  const maskedPhone = trimmedPhone.length >= 7
    ? `${trimmedPhone.slice(0, 3)}***${trimmedPhone.slice(-4)}`
    : `${trimmedPhone.slice(0, 3)}***`;
  logger.info("[sms] getSmsAuthCode request", { url, phone: maskedPhone, hasAnt: Boolean(ant), hasDog: Boolean(dog) });

  try {
    const res = await smsRequest("auth.sms_get_code", url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-MW-Version": oidcClientVersion(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SMS_REQUEST_TIMEOUT_MS),
    });
    const json = await res.json();
    const code = Number(json?.code);
    logger.info("[sms] getSmsAuthCode response", {
      httpStatus: res.status,
      bodyCode: code,
      bodyMessage: json?.message,
      hasData: Boolean(json?.data),
      dataKeys: json?.data ? Object.keys(json.data) : [],
    });
    if (code === SMS_AUTH_CODE.ok) {
      const state = typeof json.data === "string" ? json.data.trim() : "";
      if (!state) {
        logger.warn("[sms] getSmsAuthCode", { errorId: "missingState", bodyCode: code });
        return smsFailure(OIDC_ERROR_ID.idpRejected, "验证码响应缺少 state");
      }
      return { ok: true, code: SMS_AUTH_CODE.ok, state };
    }
    if (code === SMS_AUTH_CODE.sliderRequired) {
      if (!json.data?.id || !json.data?.captcha) {
        logger.warn("[sms] getSmsAuthCode", { errorId: "sliderSchemaMismatch", dataKeys: Object.keys(json?.data ?? {}) });
        return smsFailure(OIDC_ERROR_ID.idpRejected, "滑块验证响应格式不符");
      }
      return { ok: true, code: SMS_AUTH_CODE.sliderRequired, slider: json.data };
    }
    logger.warn("[sms] getSmsAuthCode", { errorId: "idpRejected", bodyCode: code, bodyMessage: json?.message, httpStatus: res.status });
    return smsFailure(
      OIDC_ERROR_ID.idpRejected,
      json?.message || `获取验证码失败（code=${String(json?.code ?? res.status)}）`,
    );
  } catch (error) {
    const errorId = isTimeoutError(error) ? OIDC_ERROR_ID.timeout : OIDC_ERROR_ID.network;
    logger.error("[sms] getSmsAuthCode fetch failed", {
      errorId,
      errorName: error?.name,
      errorMessage: error?.message,
    });
    return smsFailure(
      errorId,
      error?.message || "无法连接认证服务",
    );
  }
}

/**
 * 手机号 + 短信验证码登录。成功后走与 OIDC 完全相同的收尾与出口：
 * finalizeWithAccessToken → emitLoginResult（finalizeLoginSession + queueOidcResult）。
 *
 * @param {{ phoneNumber: string, captcha: string, state: string }} params
 * @returns {Promise<{ ok: boolean, session?: object, errorId?: string, error?: string }>}
 */
export async function loginWithSmsCode({ phoneNumber, captcha, state }) {
  // 整个登录 span（换 token + finalize + emit）包进门控：期间旧 token 的
  // 自动登出不广播，避免打断正在进行的登录（见 oidc.mjs withLoginInProgress）。
  return withLoginInProgress(() => doLoginWithSmsCode({ phoneNumber, captcha, state }));
}

async function doLoginWithSmsCode({ phoneNumber, captcha, state }) {
  const url = getSmsLoginUrl();
  if (!url) {
    logger.warn("[sms] loginWithSmsCode", { errorId: "configMissing", baseUrl: getOidcBaseUrl() });
    return smsFailure(OIDC_ERROR_ID.configMissing, "认证服务未配置，无法登录");
  }
  const phone = String(phoneNumber || "").trim();
  const code = String(captcha || "").trim();
  const onceState = String(state || "").trim();
  if (!phone || !code || !onceState) {
    logger.warn("[sms] loginWithSmsCode", {
      errorId: OIDC_ERROR_ID.idpRejected,
      reason: "invalidParams",
      hasPhone: Boolean(phone),
      hasCaptcha: Boolean(code),
      hasState: Boolean(onceState),
    });
    return smsFailure(OIDC_ERROR_ID.idpRejected, "登录参数不完整，请重新获取验证码");
  }

  // 脱敏：手机号只打前 3 位 + 尾 4 位；验证码与 state 属敏感一次性凭据，只打长度。
  const maskedPhone = phone.length >= 7
    ? `${phone.slice(0, 3)}***${phone.slice(-4)}`
    : `${phone.slice(0, 3)}***`;
  logger.info("[sms] loginWithSmsCode request", {
    url,
    phone: maskedPhone,
    captchaLen: code.length,
    stateLen: onceState.length,
  });

  let json;
  try {
    const res = await smsRequest("auth.sms_login", url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-MW-Version": oidcClientVersion(),
      },
      body: JSON.stringify({
        phoneNumber: phone,
        captcha: code,
        state: onceState,
        clientId: SMS_CLIENT_ID,
        clientType: SMS_CLIENT_TYPE,
      }),
      signal: AbortSignal.timeout(SMS_REQUEST_TIMEOUT_MS),
    });
    json = await res.json();
    logger.info("[sms] loginWithSmsCode response", {
      httpStatus: res.status,
      bodyCode: Number(json?.code),
      bodyMessage: json?.message,
      hasToken: Boolean(json?.data?.token),
    });
  } catch (error) {
    const errorId = isTimeoutError(error) ? OIDC_ERROR_ID.timeout : OIDC_ERROR_ID.network;
    logger.error("[sms] loginWithSmsCode fetch failed", {
      errorId,
      errorName: error?.name,
      errorMessage: error?.message,
    });
    return smsFailure(
      errorId,
      error?.message || "无法连接认证服务",
    );
  }

  if (Number(json?.code) !== 200 || !json?.data?.token) {
    logger.warn("[sms] loginWithSmsCode rejected", {
      errorId: OIDC_ERROR_ID.idpRejected,
      bodyCode: Number(json?.code),
      bodyMessage: json?.message,
    });
    return smsFailure(
      OIDC_ERROR_ID.idpRejected,
      json?.message || "验证码错误或已过期，请重试",
    );
  }

  const token = normalizeSmsTokenToOidc(json.data);
  if (!token) {
    return smsFailure(OIDC_ERROR_ID.accessTokenMissing, "登录响应缺少有效 token");
  }

  // 会话记录短信登录的 client_id：后续 WEB 跳转（我的用量等）按登录方式回带。
  const result = await finalizeWithAccessToken(token, { clientId: SMS_CLIENT_ID });
  // 与 OIDC 回调链同一出口：main.mjs 的 handler 完成 finalizeLoginSession +
  // queueOidcResult，渲染层经 onOidcResult 收到登录结果。
  await emitLoginResult(result);
  return result;
}
