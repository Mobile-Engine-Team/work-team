// 启动时强更检查：调 /notice/force-update/check 接口（与 IdP 页面同源）。
// 接口公开，不需要 token / userId——用当前版本号问后端"这个版本是否需要强更"。
// IdP 页面实现见 mwc-platform-portal/plugins/portal/src/hooks/useVersionUpdateCheck.ts
// 的 checkVersionByName。本模块在端侧复制该判断，使强更检查前移到系统启动时，
// 与登录流程剥离（对新登录人和老用户一视同仁）。
// fail-open：网络/解析失败不阻断启动，用户仍可进入登录页。

import { tracedRequestIntranet } from "../mobilework/traced-fetch.mjs";
import { gatewayOrigin } from "../mobilework/endpoints.mjs";
import { logger } from "../mobilework/logger.mjs";

const FORCE_UPDATE_CHECK_PATH = "/ota/management/api/v1/notice/force-update/check";
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * 启动时强更检查：用当前版本号调 POST /notice/force-update/check。
 *
 * @param {string} versionName 客户端 productVersion
 * @param {{ origin?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ needForceUpdate: boolean, versionName: string | null, updateDesc: string | null, publishTime: string | null }>}
 */
export async function checkForceUpdate(versionName, options = {}) {
  const origin = options.origin !== undefined ? options.origin : gatewayOrigin();
  if (!origin) {
    logger.warn("[updater] 登录前强更检查：网关地址未配置，跳过检查");
    return { needForceUpdate: false, versionName: null, updateDesc: null, publishTime: null };
  }

  const url = `${origin}${FORCE_UPDATE_CHECK_PATH}`;
  const fetchImpl = options.fetchImpl ?? ((url, init) =>
    tracedRequestIntranet(url, init, { egressClass: "ota", operation: "prelogin_check" }));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const body = new URLSearchParams({ versionName }).toString();
    logger.info("[updater] 登录前强更检查：发送请求", {
      接口: "POST " + url,
      入参: { versionName },
      请求头: { "Content-Type": "application/x-www-form-urlencoded" },
      请求体: body,
      超时ms: timeoutMs,
    });

    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: controller.signal,
    });

    if (!response.ok) {
      logger.warn("[updater] 登录前强更检查：HTTP状态码非2xx", {
        接口: url,
        httpStatus: response.status,
        ok: response.ok,
        判定: "response.ok === false，返回不需要强更",
      });
      return { needForceUpdate: false, versionName: null, updateDesc: null, publishTime: null };
    }

    const json = await response.json();
    // notice API: code === 0 表示成功（与 rbacmgr 的 code: 200 体系不同）
    logger.info("[updater] 登录前强更检查：收到响应", {
      接口: url,
      出参: json,
    });

    if (json.code !== 0 || !json.data) {
      logger.warn("[updater] 登录前强更检查：响应code非0或data为空", {
        接口: url,
        code: json.code,
        hasData: Boolean(json.data),
        判定: "code !== 0 || !data，返回不需要强更",
      });
      return { needForceUpdate: false, versionName: null, updateDesc: null, publishTime: null };
    }

    const data = json.data;
    if (data.dataFlag !== true) {
      logger.info("[updater] 登录前强更检查：dataFlag不为true，无需强更", {
        接口: url,
        dataFlag: data.dataFlag,
        versionName: data.versionName,
        判定: "dataFlag !== true（严格 === true），返回不需要强更",
      });
      return { needForceUpdate: false, versionName: null, updateDesc: null, publishTime: null };
    }

    logger.info("[updater] 登录前强更检查：dataFlag为true，命中强更", {
      接口: url,
      dataFlag: data.dataFlag,
      目标版本: data.versionName,
      更新说明: data.updateDesc,
      发布时间: data.publishTime,
      判定: "dataFlag === true，返回需要强更",
    });
    return {
      needForceUpdate: true,
      versionName: data.versionName ?? null,
      updateDesc: data.updateDesc ?? null,
      publishTime: data.publishTime ?? null,
    };
  } catch (error) {
    logger.error("[updater] 登录前强更检查：请求异常", {
      接口: url,
      errorName: error?.name,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    return { needForceUpdate: false, versionName: null, updateDesc: null, publishTime: null };
  } finally {
    clearTimeout(timer);
  }
}
