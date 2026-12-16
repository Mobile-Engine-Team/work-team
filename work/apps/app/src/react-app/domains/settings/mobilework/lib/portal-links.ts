/**
 * MobileWork portal 外链（非账户类）。
 *
 * 只放路径：origin 与账户外链同源，一律由主进程按 env(`CMCC_BASE`) 派生，
 * 渲染层写死内网 IP 会让 uat 包直连生产门户（见 `@/app/lib/desktop`）。
 */
import { getPortalBaseUrl, PORTAL_UNCONFIGURED_MESSAGE, getPortalBaseDomainName, PORTAL_DOMAIN_UNCONFIGURED_MESSAGE } from "@/app/lib/desktop";
import { openFeedbackExternal } from "@/react-app/domains/auth/mobilework-client";

/** 云端帮助文档路径(无需授权,直接外部浏览器打开)。 */
export const HELP_DOCS_PATH = "/#/p/portal/manual";
// export const HELP_DOCS_PATH = "/plugins/portal/useageDoc.html";

/** 解析帮助文档完整地址；门户未配置时抛错，由调用方提示。 */
export async function resolveHelpDocsUrl(): Promise<string> {
  const base = await getPortalBaseDomainName();
  if (!base) throw new Error(PORTAL_UNCONFIGURED_MESSAGE);
  return `${base}${HELP_DOCS_PATH}`;
}

/** 官网首页路径(无需授权,直接外部浏览器打开)。 */
export const OFFICIAL_SITE_PATH = "/";

/** 解析官网首页完整地址；门户域名未配置时抛错，由调用方提示。 */
export async function resolveOfficialSiteUrl(): Promise<string> {
  const base = await getPortalBaseDomainName();
  if (!base) throw new Error(PORTAL_DOMAIN_UNCONFIGURED_MESSAGE);
  return `${base}${OFFICIAL_SITE_PATH}`;
}

/**
 * 打开意见反馈工单页。主进程按当前 env 的 `CMCC_BASE` 拼地址并附带 kf token，
 * 渲染层不拼 origin、不接触 OIDC access token。失败由调用方用 i18n toast 提示，
 * 不把主进程 diagnostic 原文展示给用户。
 */
export async function openHelpFeedback(onFailure: () => void): Promise<void> {
  try {
    await openFeedbackExternal();
  } catch {
    onFailure();
  }
}
