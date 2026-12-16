import { describe, expect, test } from "bun:test";

import { resolveLoginConsentError } from "../src/react-app/domains/auth/login-consent";

const consent = (agreedTerms: boolean, agreedSimAgreement: boolean) => ({
  agreedTerms,
  agreedSimAgreement,
});

describe("login consent", () => {
  test("短信登录只要求勾选服务条款与隐私政策", () => {
    expect(resolveLoginConsentError("code", consent(false, true))).toBe("login.terms_required");
    expect(resolveLoginConsentError("code", consent(true, false))).toBeNull();
  });

  test("SIM 登录还需勾选《中国移动手机号快捷登录协议》", () => {
    expect(resolveLoginConsentError("sim", consent(true, false))).toBe("login.sim_agreement_required");
    expect(resolveLoginConsentError("sim", consent(true, true))).toBeNull();
  });
});
