import {
  getPortalBaseUrl,
  getRuntimeEndpoints,
  openDesktopUrl,
  PORTAL_UNCONFIGURED_MESSAGE,
} from "@/app/lib/desktop";
import { openUsageExternal } from "@/react-app/domains/auth/mobilework-client";

/**
 * 账户外链在门户上的路径（与环境无关；origin 由主进程按 env 派生）。
 * `usageDetails` 面向 PROD 新网关的 Web 前端（`portalfront`），供 web 回退使用；
 * 桌面端「我的用量」走 OIDC web login，由主进程按网关新旧派生前端路径
 * （PROD `portalfront` / UAT `bbsweb`，见 endpoints.mjs 的 `yunxiWebAppPath`）。
 */
export const accountLinkPaths = {
  usageDetails: "/mw2yunxi/portalfront/#/agentCenter/myUsage?platform=mobilework",
} as const;

type AccountLinkKey = keyof typeof accountLinkPaths;

/**
 * 解析账户外链的完整地址。origin 一律来自主进程（env 的 `CMCC_BASE`），
 * **不在渲染层写死** —— 写死过一次，后果是 uat 包点「我的用量」跳到生产门户。
 * 主进程下发 `yunxiMyUsage` 时优先使用；门户未配置时抛错，由调用方提示。
 */
async function resolveAccountLink(key: AccountLinkKey): Promise<string> {
  if (key === "usageDetails") {
    const endpoints = await getRuntimeEndpoints();
    if (endpoints.yunxiMyUsage) return endpoints.yunxiMyUsage;
  }
  const base = await getPortalBaseUrl();
  if (!base) throw new Error(PORTAL_UNCONFIGURED_MESSAGE);
  return `${base}${accountLinkPaths[key]}`;
}

function hasDesktopBridge(): boolean {
  if (typeof window === "undefined") return false;
  const b = (window as { __MOBILEWORK__?: { invoke?: unknown } }).__MOBILEWORK__;
  return typeof b?.invoke === "function";
}

/**
 * 打开云犀「我的用量」：桌面走主进程 OIDC web login 跳转（openOidcWebLogin + hash），
 * Web 回退到 resolveAccountLink 直接打开。
 */
export async function openUsageDetailsWithFeedback(onFailure: () => void): Promise<void> {
  try {
    if (hasDesktopBridge()) {
      await openUsageExternal();
      return;
    }
    await openDesktopUrl(await resolveAccountLink("usageDetails"));
  } catch {
    onFailure();
  }
}
