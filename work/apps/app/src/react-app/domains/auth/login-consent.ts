/** 登录页登录方式页签。 */
export type LoginTab = "code" | "sim";

/** 登录页协议勾选状态。 */
export type LoginConsent = {
  agreedTerms: boolean;
  agreedSimAgreement: boolean;
};

export type LoginConsentErrorKey = "login.terms_required" | "login.sim_agreement_required";

/**
 * 协议勾选校验：短信登录只要求《服务条款》《隐私政策》；SIM 登录额外要求
 * 《中国移动手机号快捷登录协议》。全部通过返回 null，否则返回提示文案 key。
 */
export function resolveLoginConsentError(
  tab: LoginTab,
  consent: LoginConsent,
): LoginConsentErrorKey | null {
  if (!consent.agreedTerms) return "login.terms_required";
  if (tab === "sim" && !consent.agreedSimAgreement) return "login.sim_agreement_required";
  return null;
}
