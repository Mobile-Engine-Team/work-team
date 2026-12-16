// 主进程内网请求的唯一入口 —— 统一走 Chromium 网络栈(net.fetch)。
//
// 为什么不能直接用全局 fetch:省侧办公网常见「仅系统代理可达」(内网通 /
// CMCCVPN 客户端接管系统代理)。浏览器经系统代理能开门户,而 Node/undici 的
// 裸 fetch 永远直连,会把这类机器上的登录门禁探测、OIDC token/用户信息、
// model-proxy 上游转发全部打成网络错误(工单表现:「门户能开,客户端登录报
// 网络连接失败」)。net.fetch 与浏览器共用 Chromium 网络栈,遵循系统代理。
//
// 凡是主进程发起、目标是内网网关(OIDC_BASE_URL / CMCC_BASE 派生地址)的
// HTTP 请求,一律经本模块,不要再散落使用裸 fetch(含 lazy require electron
// 的局部副本)。注意两个已知差异:
//   - 不支持 redirect: "manual"(抛 "Redirect was cancelled"),默认 follow;
//   - 与 undici 一样把 Host 列为 forbidden header,需要自定义 Host 的转发
//     仍走 node:http(见 model-proxy.forwardWithHostHeader)。
//
// plain Node(node:test)下 electron 解析为二进制路径字符串,net 为 undefined,
// 回落全局 fetch —— 本模块因此保持无 electron 顶层 import,测试无需 Electron
// 运行时(与 oidc.mjs 的 getShell 同款 lazy-require 模式)。

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function getElectronNetFetch() {
  try {
    const netFetch = require("electron").net?.fetch;
    return typeof netFetch === "function" ? netFetch : undefined;
  } catch {
    return undefined;
  }
}

async function intranetFetchDefault(url, init) {
  const netFetch = getElectronNetFetch();
  return netFetch ? netFetch(url, init) : fetch(url, init);
}

let intranetFetch = intranetFetchDefault;

/**
 * 主进程内网 HTTP 请求入口(遵循系统代理)。
 * @param {string | URL | Request} url
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export function requestIntranet(url, init) {
  return intranetFetch(url, init);
}

/**
 * Test hook:替换内网请求入口(注入桩/恢复默认)。所有消费方
 * (network-check / oidc / model-proxy)共用同一注入点。
 * @param {((url: string, init?: RequestInit) => Promise<Response>) | undefined} [handler]
 */
export function setIntranetFetchForTest(handler = undefined) {
  intranetFetch = typeof handler === "function" ? handler : intranetFetchDefault;
}
