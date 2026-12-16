// MobileWork 启动网络校验 — 探测内网办公网是否可达。
//
// 桌面端启动时先调用本模块:若无法连通内网 OIDC / OpenAPI 端点,则判定本机
// 尚未接入办公网,引导用户通过 内网网线 / 内网通 / CMCCVPN 接入。放在主进程
// 执行是因为:1) 这里能读到注入的 OIDC_BASE_URL / CMCC_BASE;
// 2) 目标是 http 内网地址,渲染进程直接 fetch 会被混合内容 / CORS 拦截。
//
// 失败开放(fail-open):仅在明确探测到「不可达」时阻塞启动;未配置内网端点
// 或设置了 MW_NETWORK_GATE_DISABLED 时直接跳过,避免误锁用户。

import { loadDemoEnvFile } from "../runtime.mjs";
import { officeProbeTarget, portalBaseUrl } from "./endpoints.mjs";
import { requestIntranet } from "./intranet-fetch.mjs";

const PROBE_TIMEOUT_MS = 5000;
const INTERNET_PROBE_TIMEOUT_MS = 2500;
const INTERNET_PROBE_URL = "http://www.msftconnecttest.com/connecttest.txt";
const INTERNET_PROBE_CONTENT = "Microsoft Connect Test";

function readEnv(key, demoEnv) {
  const value = process.env[key] ?? demoEnv[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 解析门户/协议页基址(origin)。派生口径见 endpoints.mjs（唯一事实来源）;
 * 未配置时返回 null,由渲染进程按「未配置」处理。
 * @returns {string|null}
 */
export function resolvePortalBaseUrl() {
  return portalBaseUrl();
}

/**
 * 探测内网办公网连通性。
 *
 * @param {{ request?: (url: string, init?: RequestInit) => Promise<Response>, env?: Record<string, string> }} [options]
 *   `request` 默认走统一内网入口 intranet-fetch(Chromium 网络栈,遵循系统代理),
 *   测试可注入;`env` 覆盖 env 文件读取(测试隔离用,process.env 优先级不变)。
 * @returns {Promise<{ reachable: boolean, skipped: boolean, target: string|null, status?: number, error?: string }>}
 */
export async function checkOfficeNetwork(options = {}) {
  const request = options.request ?? requestIntranet;
  const demoEnv = options.env ?? loadDemoEnvFile();

  // 显式关闭网络校验(本地开发免打扰)。
  if (readEnv("MW_NETWORK_GATE_DISABLED", demoEnv) === "1") {
    return { reachable: true, skipped: true, target: null };
  }

  const target = officeProbeTarget(demoEnv);
  // 未配置内网端点(如纯本地环境):跳过校验,不阻塞启动。
  if (!target) {
    return { reachable: true, skipped: true, target: null };
  }

  try {
    // 任何 HTTP 响应(含 4xx / 5xx)都说明内网主机可达;仅连接超时 / 网络
    // 不可达会抛错。不读取 body,拿到响应头即视为连通。
    // 注意不能用 redirect: "manual" —— net.fetch 不支持该模式(抛
    // "Redirect was cancelled");默认 follow 即可,能跟完重定向同样证明了「可达」。
    const res = await request(target, {
      method: "GET",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return { reachable: true, skipped: false, target, status: res.status };
  } catch (error) {
    return {
      reachable: false,
      skipped: false,
      target,
      error: error?.message || String(error),
    };
  }
}

/**
 * 探测本机是否能访问公网。Windows/Electron 在存在虚拟网卡时可能一直把
 * navigator.onLine 报为 true，因此运行中的回答需要一次真实的远端探测。
 *
 * @param {{ systemOnline?: boolean, request?: (url: string, init?: RequestInit) => Promise<{ status: number, text: () => Promise<string> }>, timeoutMs?: number }} [options]
 * @returns {Promise<{ reachable: boolean, source: string, status?: number, error?: string }>}
 */
export async function checkInternetNetwork(options = {}) {
  if (options.systemOnline === false) {
    return { reachable: false, source: "system" };
  }

  const request = options.request ?? fetch;
  const timeoutMs = options.timeoutMs ?? INTERNET_PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  let timeout = null;
  try {
    const result = await Promise.race([
      request(INTERNET_PROBE_URL, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      }).then(async (response) => ({
        response,
        content: (await response.text()).trim(),
      })),
      new Promise((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error(`Internet probe timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
    return {
      reachable: result.response.status === 200 && result.content === INTERNET_PROBE_CONTENT,
      source: "active-probe",
      status: result.response.status,
    };
  } catch (error) {
    return {
      reachable: false,
      source: "active-probe",
      error: error?.message || String(error),
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
