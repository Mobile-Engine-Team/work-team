// SIM 卡快捷认证登录（需规 §4.1，后端契约见《用户相关接口规范》§2）。
//
// 链路：渲染层滑块通过后（滑块在 /www/auth/login/sim 推送接口上完成，state
// 由推送成功响应签发）→ 本模块轮询 /www/auth/login/sim/result：
//   - code 302：等待手机端确认中，继续轮询（间隔 ≥1s）；
//   - code 200：data = { token, tokenHead, user }（与短信登录同形），经
//     normalizeSmsTokenToOidc 归一后走与短信/OIDC 同一 finalizeWithAccessToken
//     出口（/gm/client/ping 探活 + 安装包校验 + buildSession）；
//   - 其他 code：立即停止轮询，提示 message；
//   - 总超时（默认 30s，与 UI 冷却对齐；需规等待窗口以渲染层为准）：authSimTimeout 固定文案。
//
// B 方案契约（仅 SIM 通道；短信验证码 /www/auth/getAuthCode 不受影响，仍以
// code 200 为成功）：
//   /www/auth/login/sim（推送）：
//     - code 302：推送成功（短信/授权已下发），data 为 state → 开始轮询 /result；
//     - code 4006：需要滑块（data 为 tianai 滑块图），渲染层过完滑块带 ant/dog
//       再调一次；
//     - 其他 code：立即停止，提示 message 给 UI。
//   /www/auth/login/sim/result（轮询）：
//     - code 302：等待手机端确认中，继续轮询；
//     - code 200：登录成功，data = { token, tokenHead, user }；
//     - 其他 code：立即停止，错误 message 提示给 UI。
//
// 瞬时网络错误不立即失败：按「继续轮询」处理，直到总超时（与 302 同等待遇，
// 手机确认可能已经发生，一次抖动不应打断等待）。

import { requestIntranet } from "./intranet-fetch.mjs";
import {
  emitLoginResult,
  finalizeWithAccessToken,
  getOidcBaseUrl,
  isTimeoutError,
  oidcFailureFromError,
  OIDC_ERROR_ID,
  oidcClientVersion,
  withLoginInProgress,
} from "./oidc.mjs";
import { normalizeSmsTokenToOidc } from "./oidc-pure.mjs";
import { SMS_CLIENT_ID, SMS_CLIENT_TYPE } from "./sms-login.mjs";
import { logger } from "./logger.mjs";

/** 脱敏手机号（保留前 3 + 后 4），日志里禁止出现完整号码。 */
function maskPhone(phone) {
  const s = String(phone ?? "");
  if (s.length >= 7) return `${s.slice(0, 3)}***${s.slice(-4)}`;
  if (s.length >= 3) return `${s.slice(0, 3)}***`;
  return "***";
}

// SIM 等待时限（毫秒）。超时文案与渲染层 AUTH-35 红条一致。
// 取 57s 而非 60s：轮询超时在每轮循环顶部检查（一次请求 + 2s 间隔），最坏
// 检测点 ≈ waitTimeoutMs + 2.5s；57s 保证超时回包（~59.5s）先于渲染层 60s
// 倒计时归零，避免按钮先闪「登录中」再弹超时条的空窗。
export const SIM_WAIT_TIMEOUT_MS = 57_000;
// 文档要求轮询间隔 ≥1s；取 2.s 留出余量，避免与后端 1s 最小间隔边界冲突。
const SIM_POLL_INTERVAL_MS = 2_000;
// 单次轮询请求超时（与短信发码一致）。
const SIM_POLL_REQUEST_TIMEOUT_MS = 15_000; //接口请求15s超时

export const SIM_TIMEOUT_ERROR_ID = "authSimTimeout";
export const SIM_TIMEOUT_MESSAGE =
  "登录超时，如您的手机SIM卡不支持或没有收到登录请求，请切换到其他登录方式";

// 当前在途轮询的控制器（同一时刻只允许一轮 SIM 等待）：用户切离 SIM 页签、
// 登出或发起新一轮时经 cancelSimLogin 中止。AUTH-35：切离 SIM 页签即放弃本次
// 等待——不能让手机端迟到的确认在用户改用短信/OIDC 登录后再落一次会话。
let activePoll = null;

/** SIM 推送接口：{ Base URL }/www/auth/login/sim（200=推送成功，4006=需滑块）。 */
function getSimPushUrl() {
  const base = getOidcBaseUrl();
  return base ? `${base}/www/auth/login/sim` : null;
}

/** SIM 结果查询接口：{ Base URL }/www/auth/login/sim/result。 */
function getSimResultUrl() {
  const base = getOidcBaseUrl();
  return base ? `${base}/www/auth/login/sim/result` : null;
}

/**
 * 发起 SIM 登录推送。B 方案契约（与短信 /www/auth/getAuthCode 不同形）：
 *   - code 302：data 为 state 标识（快捷认证推送成功，可进入结果轮询）；
 *   - code 4006：data 为 tianai 滑块图，渲染层喂给 TAC 后带 ant/dog 重发；
 *   - 其他 code：idpRejected 失败。
 *
 * 注意：本通道的成功码是 302，不是 200（短信验证码通道的成功码是 200）。
 * @param {{ phone?: string, ant?: string, dog?: unknown }} payload
 * @returns {Promise<{ ok: boolean, code?: number, state?: string, slider?: unknown, errorId?: string, error?: string }>}
 */
export async function triggerSimPush(payload = {}) {
  const phone = String(payload.phone ?? "").trim();
  if (!phone) {
    logger.warn("[sim] triggerSimPush rejected", { errorId: "emptyPhone" });
    return { ok: false, errorId: OIDC_ERROR_ID.idpRejected, error: "手机号不能为空" };
  }
  const url = getSimPushUrl();
  if (!url) {
    logger.warn("[sim] triggerSimPush rejected", { errorId: "configMissing", baseUrl: getOidcBaseUrl() });
    return { ok: false, errorId: OIDC_ERROR_ID.idpRejected, error: "统一身份服务地址未配置" };
  }

  // 与文档 §2 请求契约一致：cat=手机号、ant=captchaId、dog=滑块轨迹。
  const body = { cat: phone };
  if (typeof payload.ant === "string" && payload.ant) body.ant = payload.ant;
  if (payload.dog !== undefined && payload.dog !== null) body.dog = payload.dog;
  logger.info("[sim] triggerSimPush request", {
    url,
    phone: maskPhone(phone),
    ant: JSON.stringify(body.ant),
    dog: JSON.stringify(body.dog),
  });

  try {
    const res = await requestIntranet(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-MW-Version": oidcClientVersion(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SIM_POLL_REQUEST_TIMEOUT_MS),
    });
    const json = await res.json().catch(() => null);
    const code = Number(json?.code);
    logger.info("[sim] triggerSimPush response", {
      httpStatus: res.status,
      bodyCode: code,
      bodyMessage: json?.message,
      phone: maskPhone(phone),
    });
    if (code === 302) {
      const state = typeof json.data === "string" ? json.data : String(json?.data ?? "").trim();
      if (!state) {
        logger.warn("[sim] triggerSimPush rejected", { errorId: "missingState", bodyCode: code });
        return { ok: false, errorId: OIDC_ERROR_ID.idpRejected, error: "SIM 推送响应缺少 state" };
      }
      logger.info("[sim] triggerSimPush success", { phone: maskPhone(phone), stateLength: state.length });
      return { ok: true, code: 302, state };
    }
    if (code === 4006) {
      if (!json.data?.id || !json.data?.captcha) {
        logger.warn("[sim] triggerSimPush rejected", {
          errorId: "sliderSchemaMismatch",
          dataKeys: Object.keys(json?.data ?? {}),
        });
        return { ok: false, errorId: OIDC_ERROR_ID.idpRejected, error: "SIM 推送滑块数据异常" };
      }
      logger.info("[sim] triggerSimPush slider required", {
        phone: maskPhone(phone),
        captchaId: json.data.id,
      });
      return { ok: true, code: 4006, slider: json.data };
    }
    // 302 / 4006 之外的 code 一律视为后端拒绝，message 透传后端原文。
    // 不再按 code 写死分支：408（限流）、其他业务错误码由后端 message 自描述。
    logger.warn("[sim] triggerSimPush rejected", {
      errorId: "idpRejected",
      bodyCode: code,
      bodyMessage: json?.message,
      httpStatus: res.status,
      phone: maskPhone(phone),
    });
    return {
      ok: false,
      errorId: OIDC_ERROR_ID.idpRejected,
      error: String(json?.message || "SIM 推送失败"),
    };
  } catch (error) {
    const errorId = isTimeoutError(error) ? OIDC_ERROR_ID.timeout : OIDC_ERROR_ID.network;
    logger.error("[sim] triggerSimPush fetch failed", {
      errorId,
      errorName: error?.name,
      errorMessage: error?.message,
      phone: maskPhone(phone),
    });
    if (isTimeoutError(error)) {
      return { ok: false, errorId: OIDC_ERROR_ID.network, error: "网络请求超时，请检查网络后重试" };
    }
    return oidcFailureFromError(error, "SIM 推送请求失败");
  }
}

/**
 * 轮询 SIM 登录结果直到手机端确认（302→继续 / 200→成功 / 其他→立即失败），
 * 成功后与短信登录共用 finalizeWithAccessToken 收尾并 emit（channel: "sim"）。
 * @param {{ phoneNumber?: string, state?: string, pollIntervalMs?: number, waitTimeoutMs?: number }} payload
 * @returns {Promise<{ ok: boolean, errorId?: string, error?: string }>}
 */
export async function loginWithSimCode(payload = {}) {
  // 整个登录 span（轮询等待用户确认 + finalize + emit）包进门控：等待窗口长
  // （用户手机确认 30s+），期间旧 token 的自动登出不广播（见 oidc.mjs
  // withLoginInProgress）。
  return withLoginInProgress(() => doLoginWithSimCode(payload));
}

async function doLoginWithSimCode(payload = {}) {
  const phoneNumber = String(payload.phoneNumber ?? "").trim();
  const state = String(payload.state ?? "").trim();
  if (!phoneNumber || !state) {
    logger.warn("[sim] loginWithSimCode rejected", {
      errorId: "missingArgs",
      hasPhone: Boolean(phoneNumber),
      hasState: Boolean(state),
    });
    return { ok: false, errorId: OIDC_ERROR_ID.idpRejected, error: "手机号或 state 缺失" };
  }
  const url = getSimResultUrl();
  if (!url) {
    logger.warn("[sim] loginWithSimCode rejected", { errorId: "configMissing", baseUrl: getOidcBaseUrl() });
    return { ok: false, errorId: OIDC_ERROR_ID.idpRejected, error: "统一身份服务地址未配置" };
  }

  const pollIntervalMs = Number(payload.pollIntervalMs) > 0 ? Number(payload.pollIntervalMs) : SIM_POLL_INTERVAL_MS;
  const waitTimeoutMs = Number(payload.waitTimeoutMs) > 0 ? Number(payload.waitTimeoutMs) : SIM_WAIT_TIMEOUT_MS;
  logger.info("[sim] loginWithSimCode start", {
    url,
    phone: maskPhone(phoneNumber),
    stateLength: state.length,
    pollIntervalMs,
    waitTimeoutMs,
  });

  const body = JSON.stringify({
    phoneNumber,
    captcha: "LOGIN",
    clientId: SMS_CLIENT_ID,
    clientType: SMS_CLIENT_TYPE,
    state,
  });
  const deadline = Date.now() + waitTimeoutMs;
  const startTime = Date.now();

  // 新一轮等待顶掉旧轮询（重新发送场景）：旧的静默中止，不产生任何结果。
  cancelSimLogin();
  const controller = new AbortController();
  const aborted = { cancelled: false };
  activePoll = { controller, aborted };

  // 网络抖动按「继续等待」处理：手机端可能已完成确认，一次失败不应打断轮询。
  // 只有确定性的业务终态（非 302/200 的 code）才立即停止。
  let tokenData = null;
  let pollRound = 0;
  try {
    while (true) {
      if (Date.now() >= deadline) {
        logger.warn("[sim] loginWithSimCode timeout", {
          phone: maskPhone(phoneNumber),
          waitTimeoutMs,
          pollRounds: pollRound,
        });
        return { ok: false, errorId: SIM_TIMEOUT_ERROR_ID, error: SIM_TIMEOUT_MESSAGE };
      }
      let outcome;
      try {
        outcome = await pollSimResultOnce(url, body, controller.signal);
      } catch (error) {
        // 取消（请求被 abort）直接退出循环；其余按瞬时错误继续等待。
        if (controller.signal.aborted) break;
        pollRound += 1;
        logger.warn("[sim] poll transient error, keep waiting", {
          phone: maskPhone(phoneNumber),
          pollRound,
          errorName: error?.name,
          errorMessage: error?.message,
        });
        outcome = { kind: "retry" };
      }
      if (outcome.kind === "token") {
        tokenData = outcome.data;
        pollRound += 1;
        logger.info("[sim] poll token received", {
          phone: maskPhone(phoneNumber),
          pollRound,
          elapsedMs: Date.now() - startTime,
        });
        break;
      }
      if (outcome.kind === "rejected") {
        pollRound += 1;
        logger.warn("[sim] poll rejected by idp", {
          phone: maskPhone(phoneNumber),
          pollRound,
          bodyCode: outcome.bodyCode,
          bodyMessage: outcome.message,
        });
        return { ok: false, errorId: OIDC_ERROR_ID.idpRejected, error: outcome.message };
      }
      // kind === "retry"（302 等待确认）：睡到下一轮。
      pollRound += 1;
      logger.info("[sim] poll waiting phone confirm", {
        phone: maskPhone(phoneNumber),
        pollRound,
        elapsedMs: Date.now() - startTime,
      });
      // sleep 唯一 reject 原因是取消 abort，由外层 catch 收口。
      await sleep(pollIntervalMs, controller.signal);
    }
  } catch {
    // 等待间隔被取消：静默退出（aborted.cancelled 已置位）。
  } finally {
    if (activePoll?.aborted === aborted) activePoll = null;
  }
  // 用户已放弃本次等待（切 Tab / 登出 / 重发）：丢弃结果，不落会话。
  // 与 OIDC 取消同款约定：取消不是失败，渲染层按 error 原文静默不展示。
  if (aborted.cancelled) {
    logger.info("[sim] loginWithSimCode cancelled", {
      phone: maskPhone(phoneNumber),
      pollRounds: pollRound,
      elapsedMs: Date.now() - startTime,
    });
    return { ok: false, errorId: OIDC_ERROR_ID.fallback, error: "SIM_LOGIN_CANCELLED" };
  }

  const token = normalizeSmsTokenToOidc(tokenData);
  if (!token) {
    logger.error("[sim] loginWithSimCode token normalize failed", {
      phone: maskPhone(phoneNumber),
      pollRounds: pollRound,
    });
    return { ok: false, errorId: OIDC_ERROR_ID.tokenExchange, error: "SIM 登录令牌解析失败" };
  }
  // 会话记录 SIM 登录的 client_id（与短信共用一套），供后续 WEB 跳转回带。
  const finalized = await finalizeWithAccessToken(token, { clientId: SMS_CLIENT_ID });
  if (!finalized.ok || !finalized.session) {
    logger.warn("[sim] loginWithSimCode finalize failed", {
      phone: maskPhone(phoneNumber),
      errorId: finalized.errorId,
      error: finalized.error,
    });
    return finalized;
  }
  logger.info("[sim] loginWithSimCode success", {
    phone: maskPhone(phoneNumber),
    pollRounds: pollRound,
    elapsedMs: Date.now() - startTime,
  });
  await emitLoginResult({ ok: true, session: finalized.session, channel: "sim" });
  return { ok: true };
}

/**
 * 中止在途的 SIM 结果轮询（切离 SIM 页签 / 登出 / 发起新登录）。静默：被中止
 * 的等待不再产生任何登录结果；返回是否确有在途轮询被中止。
 * @returns {boolean}
 */
export function cancelSimLogin() {
  const poll = activePoll;
  if (!poll) return false;
  poll.aborted.cancelled = true;
  poll.controller.abort();
  activePoll = null;
  return true;
}

/**
 * 单次结果查询。返回：
 *   - { kind: "token", data }：code 200，data 为 { token, tokenHead, user }；
 *   - { kind: "retry" }：code 302（等待手机端确认中）；
 *   - { kind: "rejected", message, bodyCode }：其他 code，轮询立即终止。
 * @param {string} url
 * @param {string} body JSON 字符串
 * @param {AbortSignal} signal 取消信号（切 Tab / 登出）；与单次请求超时组合。
 * @returns {Promise<{ kind: "token", data: object } | { kind: "retry" } | { kind: "rejected", message: string, bodyCode: number }>}
 */
async function pollSimResultOnce(url, body, signal) {
  const res = await requestIntranet(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-MW-Version": oidcClientVersion(),
    },
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(SIM_POLL_REQUEST_TIMEOUT_MS)]),
  });
  const json = await res.json().catch(() => null);
  const code = Number(json?.code);
  if (code === 200) {
    if (!json?.data || typeof json.data !== "object" || typeof json.data.token !== "string") {
      logger.warn("[sim] poll result missing token", { httpStatus: res.status, bodyCode: code });
      throw new Error("SIM result response missing token");
    }
    return { kind: "token", data: json.data };
  }
  if (code === 302) return { kind: "retry" };
  return {
    kind: "rejected",
    message: String(json?.message || "SIM 登录失败"),
    bodyCode: code,
  };
}

/** 轮询间隔等待；外部取消（abort）立即结束等待并 reject AbortError。 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
