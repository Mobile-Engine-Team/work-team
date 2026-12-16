import { describe, expect, test } from "bun:test";
import { loginErrorDetail, loginErrorMessage, resolveOidcError, sliderFailureMessage } from "./oidc-error";

describe("OIDC 登录错误解析", () => {
  test("token 交换失败：registry 身份保留，服务端 message 挂 diagnosticMessage", () => {
    const error = resolveOidcError({
      errorId: "authOidcTokenExchange",
      error: "授权码无效或已过期",
    });
    expect(error?.id).toBe("authOidcTokenExchange");
    expect(error?.code).toBe("MW101050021");
    expect(error?.title).toBe("认证令牌交换失败");
    expect(error?.diagnosticMessage).toBe("授权码无效或已过期");
  });

  test("缺省 errorId 时按原文关键词降级归类", () => {
    const error = resolveOidcError({ error: "Token endpoint returned 500" });
    expect(error?.id).toBe("authOidcTokenExchange");
    expect(error?.diagnosticMessage).toBe("Token endpoint returned 500");
  });

  test("无错误原文时不带 diagnosticMessage", () => {
    const error = resolveOidcError({ errorId: "authOidcStateInvalid" });
    expect(error?.id).toBe("authOidcStateInvalid");
    expect(error?.diagnosticMessage).toBeUndefined();
  });

  test("用户主动取消不是失败，返回 null", () => {
    expect(resolveOidcError({ errorId: "authOidcLogin", error: "OIDC_LOGIN_CANCELLED" })).toBeNull();
  });

  test("SIM 登录等待被取消同样静默，返回 null", () => {
    expect(resolveOidcError({ errorId: "authOidcLogin", error: "SIM_LOGIN_CANCELLED" })).toBeNull();
  });

  test("原文含敏感查询串时脱敏后展示", () => {
    const error = resolveOidcError({
      errorId: "authOidcNetwork",
      error: "fetch failed: https://gw.example.com/mw/auth/oauth2/token?code=abc123",
    });
    expect(error?.diagnosticMessage).toBe(
      "fetch failed: https://gw.example.com/mw/auth/oauth2/token?code=[REDACTED]",
    );
  });

  test("安装包版本不在云端列表：title/description 给阻断说明与恢复动作，error 原文挂 diagnosticMessage 供复制", () => {
    const error = resolveOidcError({
      errorId: "authPackageBlocked",
      error: "当前安装包版本 MW-V1.0.9 不在云端可见版本列表中",
    });
    expect(error?.id).toBe("authPackageBlocked");
    expect(error?.code).toBe("MW101050060");
    // zh.ts 的 package_blocked.title 现为完整阻断说明长句（含内测联系渠道），
    // 断言关键字而非逐字全文，避免文案微调反复打断测试。
    expect(error?.title).toContain("登录已被阻断");
    expect(error?.title).toContain("MobileWork 安装包");
    expect(error?.description).toContain("下载最新的 MobileWork 安装包");
    expect(error?.diagnosticMessage).toBe("当前安装包版本 MW-V1.0.9 不在云端可见版本列表中");
  });
});

describe("登录错误块第二行", () => {
  test("钥匙串被锁：展示 registry 的解锁指引，而不是主进程技术原文", () => {
    const error = resolveOidcError({
      errorId: "authVaultKeychainLocked",
      error: "secret-vault: the OS keychain is locked, so the persisted DEK cannot be read",
    });
    expect(error?.title).toBe("请先解锁系统钥匙串");
    expect(error?.code).toBe("MW101050059");
    expect(error?.diagnosticMessage).toBe(
      "secret-vault: the OS keychain is locked, so the persisted DEK cannot be read",
    );
    // loginErrorDetail 返回 string | null，error?.description 是 string | undefined；
    // 运行时同值，补 ?? null 让断言两侧同类型。
    expect(loginErrorDetail(error!)).toBe(error?.description ?? null);
    expect(loginErrorDetail(error!)).toContain("解锁系统钥匙串");
  });

  test("其余身份仍展示诊断原文；没有原文时没有第二行", () => {
    const withRaw = resolveOidcError({ errorId: "authOidcTokenExchange", error: "授权码无效或已过期" });
    expect(loginErrorDetail(withRaw!)).toBe("授权码无效或已过期");

    const noRaw = resolveOidcError({ errorId: "authOidcStateInvalid" });
    expect(loginErrorDetail(noRaw!)).toBeNull();
  });
});

describe("登录页错误条唯一文案", () => {
  test("有诊断原文时只展示原因，不含错误标题与错误码", () => {
    const error = resolveOidcError({
      errorId: "authOidcIdpRejected",
      error: "手机号、验证码错误或已过期，您还有8次机会",
    });
    expect(loginErrorMessage(error!)).toBe("手机号、验证码错误或已过期，您还有8次机会");
    expect(loginErrorMessage(error!)).not.toContain(error!.title);
    expect(loginErrorMessage(error!)).not.toContain(error!.code);
  });

  test("没有诊断原文时回落身份描述，仍不含错误码", () => {
    const error = resolveOidcError({ errorId: "authOidcStateInvalid" });
    expect(loginErrorMessage(error!)).toBe(error!.description);
    expect(loginErrorMessage(error!)).not.toContain(error!.code);
  });

  test("钥匙串被锁时只展示解锁指引", () => {
    const error = resolveOidcError({
      errorId: "authVaultKeychainLocked",
      error: "secret-vault: the OS keychain is locked",
    });
    expect(loginErrorMessage(error!)).toContain("解锁系统钥匙串");
    expect(loginErrorMessage(error!)).not.toContain("secret-vault");
    expect(loginErrorMessage(error!)).not.toContain(error!.code);
  });

  test("版本校验服务不可用时优先展示后端返回的说明原文", () => {
    // 主进程把网关 502 的 message 作为 error 传出，登录页第二行必须原样展示，
    // 不能被 registry 的通用描述盖掉。
    const error = resolveOidcError({
      errorId: "authPackageCheckUnavailable",
      error: "用户信息查询接口调用失败",
    });
    expect(loginErrorMessage(error!)).toContain("用户信息查询接口调用失败");
    expect(loginErrorMessage(error!)).not.toContain(error!.code);
  });
});

describe("滑块通道失败文案", () => {
  test("ipcError.diagnosticMessage 存在时优先展示后端原文（如限流提示），而非「标题(错误码)」格式化串", () => {
    // normalizeMobileWorkIpcResult 把后端 message 降级进 diagnosticMessage 后，
    // error 被 localizeMobileWorkIpcResult 改写成 registry 标题 + 兜底码。
    expect(
      sliderFailureMessage({
        error: "认证服务拒绝登录(MW109000001)\n认证服务拒绝了本次登录请求",
        ipcError: { diagnosticMessage: "请求太频繁，请1分钟后再试" },
      }),
    ).toBe("请求太频繁，请1分钟后再试");
  });

  test("diagnosticMessage 缺失或空白时回落 error 原文", () => {
    expect(sliderFailureMessage({ error: "SIM 推送失败" })).toBe("SIM 推送失败");
    expect(sliderFailureMessage({ error: "SIM 推送失败", ipcError: {} })).toBe("SIM 推送失败");
    expect(sliderFailureMessage({ error: "SIM 推送失败", ipcError: { diagnosticMessage: "   " } })).toBe(
      "SIM 推送失败",
    );
  });
});

describe("短信/SIM 登录提交失败文案（auth-provider 消费口径）", () => {
  // 复现 2026-10-19 现场：后端 406「手机号、验证码错误或已过期，您还有4次机会」
  // 被 IPC 链降级进 ipcError.diagnosticMessage，error 变成 authOidcIdpRejected
  // 标题 + MW109000001 兜底码的格式化串。消费点若直接用 error，登录页会显示
  // 嵌套的「认证服务拒绝登录(MW101050014) / 认证服务拒绝登录(MW109000001)…」，
  // 真正的验证码错误提示丢失。
  const localizedSmsFailure = {
    ok: false,
    errorId: "authOidcIdpRejected",
    error: "认证服务拒绝登录(MW109000001)\n统一认证服务未批准本次登录，请确认账号权限后重试。",
    ipcError: { diagnosticMessage: "手机号、验证码错误或已过期，您还有4次机会" },
  } as const;

  test("loginWithSms：展示后端原文，registry 身份仍是 authOidcIdpRejected(MW101050014)", () => {
    const error = resolveOidcError({
      errorId: "authOidcIdpRejected",
      error: sliderFailureMessage({
        error: localizedSmsFailure.error,
        ipcError: localizedSmsFailure.ipcError,
      }),
    });
    expect(error?.id).toBe("authOidcIdpRejected");
    expect(error?.code).toBe("MW101050014");
    expect(loginErrorDetail(error!)).toBe("手机号、验证码错误或已过期，您还有4次机会");
  });

  test("ipcError 缺失（invoke reject 回落路径）时仍回落 error 格式化串，不空窗", () => {
    const message = sliderFailureMessage({ error: localizedSmsFailure.error });
    expect(message).toBe(localizedSmsFailure.error);
  });
});
