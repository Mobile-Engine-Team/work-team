import {
  resolveMobileWorkError,
  withDiagnosticMetadata,
  type MobileWorkError,
  type MobileWorkErrorId,
} from "../shared/errors/mobilework-error";
import type { OidcResult } from "./mobilework-client";

/**
 * 主进程未携带 errorId 时，按 error 原文关键词降级归类到 registry 错误 id。
 */
export function legacyOidcErrorId(value: string): MobileWorkErrorId {
  const normalized = value.toLowerCase();
  if (normalized.includes("desktop") && normalized.includes("only")) return "authOidcDesktopRequired";
  if (normalized.includes("state")) return "authOidcStateInvalid";
  if (normalized.includes("userinfo") || normalized.includes("user info")) return "authOidcUserInfo";
  if (normalized.includes("timeout")) return "authOidcTimeout";
  if (normalized.includes("exchange") || normalized.includes("token")) return "authOidcTokenExchange";
  if (
    normalized.includes("network") ||
    normalized.includes("fetch") ||
    normalized.includes("econn") ||
    normalized.includes("unreachable")
  ) {
    return "authOidcNetwork";
  }
  return "authOidcLogin";
}

/**
 * OIDC 登录失败 → 展示身份。registry 身份（title/code/文案）是展示权威；主进程
 * 透传的服务端原文（如 /mw/auth/oauth2/token 返回的 message）经脱敏后挂到
 * diagnosticMessage，由登录页错误框展示具体原因。用户主动取消不是失败，返回 null
 * （OIDC 浏览器登录与 SIM 等待共用此约定，哨兵见 OIDC_LOGIN_CANCELLED /
 * SIM_LOGIN_CANCELLED）。
 */
export function resolveOidcError({ errorId, error }: Pick<OidcResult, "errorId" | "error">): MobileWorkError | null {
  const value = error?.trim();
  if (value?.includes("OIDC_LOGIN_CANCELLED") || value?.includes("SIM_LOGIN_CANCELLED")) return null;
  const base = resolveMobileWorkError(errorId ?? (value ? legacyOidcErrorId(value) : "authOidcLogin"));
  return value ? withDiagnosticMetadata(base, { error: value }) : base;
}

/**
 * 登录页错误条的原因行。
 *
 * 默认用主进程/服务端的诊断原文——但有些身份 registry 自己就能把原因和恢复动
 * 作讲清楚，此时本地化的 `description` 才是用户文案，主进程原文（实现细节，如
 * "the OS keychain is locked…"）只应进诊断上报，不能展示给用户。
 */
export function loginErrorDetail(error: MobileWorkError): string | null {
  if (error.id === "authVaultKeychainLocked") return error.description;
  return error.diagnosticMessage ?? null;
}

/**
 * 登录页错误条的唯一展示文案：只展示原因行，不展示错误标题与错误码。
 * 优先诊断原文（钥匙串锁定用身份描述里的解锁指引），没有原文时用身份描述。
 */
export function loginErrorMessage(error: MobileWorkError): string {
  return loginErrorDetail(error) ?? error.description;
}

/**
 * 滑块通道（发码 / SIM 推送）失败的展示文案：优先主进程透传的服务端原文。
 *
 * normalizeMobileWorkIpcResult 会把主进程纯字符串 error 降级进
 * ipcError.diagnosticMessage，error 只剩「registry 标题(错误码)」格式化串——
 * 直接展示会丢掉「请求太频繁，请1分钟后再试」这类后端可读提示（滑块通道
 * 契约：后端 message 直接透传给用户，不做分支改写）。
 */
export function sliderFailureMessage(res: {
  error: string;
  ipcError?: { diagnosticMessage?: string };
}): string {
  return res.ipcError?.diagnosticMessage?.trim() || res.error;
}
