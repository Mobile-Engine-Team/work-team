import { describe, expect, test } from "bun:test";
import {
  formatMobileWorkError,
  formatMobileWorkErrorTitle,
  mobileWorkErrorMetadata,
  parseMobileWorkErrorMetadata,
  resolveMobileWorkBoundaryError,
  resolveMobileWorkError,
  resolveMobileWorkConnectorError,
  resolveMobileWorkExtensionError,
  resolveMobileWorkHttpError,
  resolveSessionRetryNetworkGatePresentation,
  isRetryNetworkUnreachableError,
  type MobileWorkErrorId,
} from "./mobilework-error";

describe("MobileWork error registry", () => {
  test("紧凑标题固定为 title(code)", () => {
    const error = resolveMobileWorkError("authLoginNetwork");
    expect(formatMobileWorkErrorTitle(error)).toBe(`${error.title}(${error.code})`);
  });

  test("错误元数据可安全往返", () => {
    const error = resolveMobileWorkError("networkTimeout");
    expect(parseMobileWorkErrorMetadata(mobileWorkErrorMetadata(error))).toEqual(error);
    expect(parseMobileWorkErrorMetadata({ code: error.code })).toBeNull();
  });

  test("modelStreamIdleTimeout：掐流引导文案带 minutes/count 参数与恢复动作", () => {
    const error = resolveMobileWorkError("modelStreamIdleTimeout", { minutes: 3, count: 10 });
    expect(error.code).toBe("MW104032002");
    expect(error.title).toBe("模型服务长时间未响应");
    expect(error.description).toContain("3 分钟");
    expect(error.description).toContain("10 次");
    expect(error.retryable).toBe("conditional");
    expect(error.action).toBe("RETRY_LATER");
    expect(parseMobileWorkErrorMetadata(mobileWorkErrorMetadata(error))).toEqual(error);
  });

  test("HTTP 错误按状态码解析且不展示原始文案", () => {
    const error = resolveMobileWorkHttpError(404);
    expect(error.code).toBe("MW100012011");
    expect(formatMobileWorkError(error)).toBe(`${error.title}(${error.code})\n${error.description}`);
  });

  test("HTTP 超时与服务不可用使用不同错误码", () => {
    expect(resolveMobileWorkHttpError(408).code).toBe("MW108032003");
    expect(resolveMobileWorkHttpError(504).code).toBe("MW108032003");
    expect(resolveMobileWorkHttpError(503).code).toBe("MW109030010");
  });

  test("通用展示边界保留结构化 HTTP 身份并隔离原始文案", () => {
    const error = resolveMobileWorkBoundaryError(
      {
        status: 503,
        error: "Bearer secret admin@example.test /Users/noah/config.json",
      },
      "httpRequestFailed",
      "cloud",
    );

    expect(error.id).toBe("httpUnavailable");
    expect(error.domain).toBe("cloud");
    expect(error.boundary).toBe("cloud");
    expect(error.httpStatus).toBe(503);
    expect(formatMobileWorkError(error)).not.toContain("admin@example.test");
    expect(error.diagnosticMessage).not.toContain("admin@example.test");
    expect(error.diagnosticMessage).toContain("[REDACTED_EMAIL]");
  });

  test("通用展示边界从 reason 字段提取脱敏诊断", () => {
    const error = resolveMobileWorkBoundaryError(
      { reason: "Bearer secret updater@example.test" },
      "ipcDesktopFailed",
      "updater",
    );

    expect(formatMobileWorkError(error)).not.toContain("updater@example.test");
    expect(error.diagnosticMessage).toContain("[REDACTED_EMAIL]");
  });

  test("数智员工请求与卸载异常显示注册文案，不泄露原始错误", () => {
    const raw = new Error("Bearer secret employee@example.test");
    const requestError = Object.assign(raw, { status: 503, code: 403001 });
    const request = resolveMobileWorkBoundaryError(requestError, "httpRequestFailed", "staff");
    expect(request.id).toBe("httpUnavailable");
    expect(request.domain).toBe("staff");
    expect(formatMobileWorkError(request)).not.toContain(raw.message);
    expect(request.diagnosticMessage).not.toContain("employee@example.test");
    for (const value of [raw, { ok: false, error: raw.message }]) {
      const removal = resolveMobileWorkExtensionError(value, "expertDeleteFailed");
      expect(removal.id).toBe("expertDeleteFailed");
      expect(formatMobileWorkError(removal)).not.toContain(raw.message);
    }
  });

  test("OIDC 各失败节点解析为独立错误码", () => {
    const expectedCodes: Array<[MobileWorkErrorId, string]> = [
      ["authOidcConfigMissing", "MW201011003"],
      ["authOidcCallbackUnavailable", "MW101030001"],
      ["authOidcCallbackInvalid", "MW201010006"],
      ["authOidcAuthorizationCodeMissing", "MW201011001"],
      ["authOidcStateMissing", "MW201011008"],
      ["authOidcStateInvalid", "MW201010008"],
      ["authOidcIdpRejected", "MW101050014"],
      ["authOidcTokenExchange", "MW101050021"],
      ["authOidcNetwork", "MW101050022"],
      ["authOidcUserInfo", "MW101050023"],
      ["authOidcAccessTokenMissing", "MW201011009"],
      ["authOidcTimeout", "MW101032034"],
      ["authOidcBrowserOpen", "MW101050055"],
      ["authOidcCallbackStart", "MW101050056"],
      ["authVaultKeychainLocked", "MW101050059"],
      ["authVaultNoKeychain", "MW101050061"],
      ["authOidcDesktopRequired", "MW101030015"],
    ];

    for (const [id, code] of expectedCodes) {
      expect(resolveMobileWorkError(id).code).toBe(code);
      expect(code).not.toBe("MW101050044");
    }
  });

  test("模型与会话失败节点解析为独立错误码", () => {
    const expectedCodes: Array<[MobileWorkErrorId, string]> = [
      ["modelAutoRequestInvalid", "MW104010001"],
      ["modelAutoTargetMissing", "MW204011011"],
      ["modelConfigReadbackFailed", "MW104050015"],
      ["modelConfigWriteFailed", "MW104050016"],
      ["modelConfigRollbackFailed", "MW104050017"],
      ["modelProviderMigrationFailed", "MW104050038"],
      ["modelUnavailable", "MW104030001"],
      ["modelGrayUnreleased", "MW104030005"],
      ["modelPresetUnavailable", "MW104030006"],
      ["modelResourceMissing", "MW104030007"],
      ["composerModelUnavailable", "MW104030002"],
      ["sessionStopFailed", "MW103050074"],
      ["sessionRetryExhausted", "MW103050002"],
      ["sessionRetryNetworkGate", "MW103050008"],
      ["compactionFailed", "MW204015003"],
    ];

    for (const [id, code] of expectedCodes) {
      const error = resolveMobileWorkError(id);
      expect(error.code).toBe(code);
      expect(error.title).not.toBe(error.description);
      expect(formatMobileWorkError(error)).toContain(`(${code})\n`);
    }
  });

  test("网络 gate 展示按 target 切换描述", () => {
    const withoutTarget = resolveSessionRetryNetworkGatePresentation(null);
    expect(withoutTarget.code).toBe("MW103050008");
    expect(formatMobileWorkError(withoutTarget)).toContain("(MW103050008)");

    const withTarget = resolveSessionRetryNetworkGatePresentation("http://example.test");
    expect(withTarget.code).toBe("MW103050008");
    expect(withTarget.description).toContain("http://example.test");
  });

  test("重试网络不可达身份覆盖 office/internet/both/gate", () => {
    expect(isRetryNetworkUnreachableError(resolveMobileWorkError("sessionRetryNetworkBothDown"))).toBe(true);
    expect(isRetryNetworkUnreachableError(resolveMobileWorkError("sessionRetryNetworkGate"))).toBe(true);
    expect(isRetryNetworkUnreachableError(resolveMobileWorkError("sessionRetryNetworkOk"))).toBe(false);
    expect(isRetryNetworkUnreachableError(null)).toBe(false);
  });

  test("技能与专家旧错误别名映射为稳定数字错误码", () => {
    const expected = [
      ["invalid_skill", "MW205010906"],
      ["revision-conflict", "MW105013902"],
      ["recovery-failed", "MW105041900"],
      ["proposal-too-large", "MW205015901"],
      ["manager-runtime-missing", "MW109030900"],
      ["workspace_not_found", "MW205015902"],
    ] as const;

    for (const [causeCode, code] of expected) {
      const error = resolveMobileWorkExtensionError({ errorCode: causeCode });
      expect(error.code).toBe(code);
      expect(error.title).not.toBe(error.description);
      expect(formatMobileWorkError(error)).toContain(`(${code})\n`);
    }
  });

  test("连接器错误身份、兼容别名和数字码解析为同一展示", () => {
    const byId = resolveMobileWorkConnectorError({ errorId: "mcpConnectFailed" });
    const byAlias = resolveMobileWorkConnectorError({ causeCode: "mcp_connect_failed" });
    const byCode = resolveMobileWorkConnectorError({ code: "MW106050009" });

    expect(byId.id).toBe(byAlias.id);
    expect(byAlias.id).toBe(byCode.id);
    expect(byCode.code).toBe("MW106050009");
    expect(byCode.title).not.toBe(byCode.description);
  });

  test("连接器第三方原始错误不会进入用户展示", () => {
    const providerMessage = "invalid_auth token=xoxb-secret /Users/test/config.json";
    const error = resolveMobileWorkConnectorError({
      causeCode: "slack_auth_failed",
      diagnosticMessage: providerMessage,
    });

    expect(error.code).toBe("MW106050002");
    expect(formatMobileWorkError(error)).not.toContain(providerMessage);
    expect(formatMobileWorkError(error)).not.toContain("xoxb-secret");
  });
});
