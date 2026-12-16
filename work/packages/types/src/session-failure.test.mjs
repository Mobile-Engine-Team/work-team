import assert from "node:assert/strict";
import test from "node:test";

import {
  FEEDBACK_EXCEPTION_CONTEXT_SCHEMA,
  SESSION_FAILURE_ACTIONS,
  SESSION_FAILURE_CATALOG,
  classifyMomaError,
  normalizeFeedbackExceptionContext,
  rateLimitIdentityForMessage,
  sessionFailureDefinition,
  sessionFailureIdentityForAbortReason,
  sessionFailureOrigin,
} from "./session-failure.mjs";

test("目录完整：动作合法、中止必带继续执行（用户主动取消除外）、失败至少有一个出口", () => {
  for (const [id, definition] of Object.entries(SESSION_FAILURE_CATALOG)) {
    for (const action of definition.actions) {
      assert.ok(SESSION_FAILURE_ACTIONS.includes(action), `${id} has unknown action ${action}`);
    }
    // 用户主动取消由用户明确结束本轮，产品口径不提供后续动作；其余中止卡保留继续执行。
    if (definition.state === "abort" && id !== "sessionUserStopped") {
      assert.ok(definition.actions.includes("continue"), `${id} must offer continue`);
    }
    if (definition.state === "failure" && id !== "contentRejected") {
      assert.ok(
        definition.actions.includes("resend") || definition.actions.includes("change-model"),
        `${id} must offer resend or change-model`,
      );
    }
  }
});

test("中止卡按钮按 20261104 产品口径：用户取消无动作，重复输出只留继续执行", () => {
  assert.deepEqual(SESSION_FAILURE_CATALOG.sessionUserStopped.actions, []);
  assert.deepEqual(SESSION_FAILURE_CATALOG.sessionRepeatedOutput.actions, ["continue"]);
  assert.deepEqual(SESSION_FAILURE_CATALOG.sessionInterrupted.actions, ["continue"]);
});

test("中止原因映射到四张中止卡，没有原因时按 A4 兜底", () => {
  assert.equal(sessionFailureIdentityForAbortReason("user-stop"), "sessionUserStopped");
  assert.equal(sessionFailureIdentityForAbortReason("repeated-output"), "sessionRepeatedOutput");
  assert.equal(sessionFailureIdentityForAbortReason("permission-timeout"), "sessionPermissionTimeout");
  assert.equal(sessionFailureIdentityForAbortReason("app-exit-or-engine-restart"), "sessionInterrupted");
  assert.equal(sessionFailureIdentityForAbortReason(null), "sessionInterrupted");
  assert.equal(sessionFailureIdentityForAbortReason(undefined), "sessionInterrupted");
});

test("未知身份按失败 + 重新发送兜底", () => {
  const definition = sessionFailureDefinition("no.such.identity");
  assert.equal(definition.state, "failure");
  assert.deepEqual(sessionFailureDefinition("no.such.identity").actions, ["resend"]);
});

test("按钮集合逐张对齐 SRS 4.2.2/4.2.4/4.2.5 的动作列", () => {
  // 左：目录身份；右：SRS 表里该卡「操作/建议动作」列的顺序。
  const srs = {
    // 4.2.4 F1–F14
    providerAuthCredentialInvalid: ["resend", "change-model"],
    providerAuthCredentialExpired: ["resend", "report", "feedback", "change-model"],
    providerAuthQuotaExhausted: ["resend"],
    rateLimit: ["resend", "report", "feedback", "change-model"],
    modelTpmLimited: ["resend", "feedback", "report", "change-model"],
    modelRpmLimited: ["resend", "feedback", "report", "change-model"],
    networkDns: ["resend", "report", "feedback", "change-model"],
    networkRefused: ["resend", "report", "feedback", "change-model"],
    networkTimeout: ["resend", "report", "feedback", "change-model"],
    modelStreamIdleTimeout: ["resend", "report", "feedback", "change-model"],
    modelStreamEmpty: ["resend", "report", "feedback", "change-model"],
    networkUnreachable: ["resend", "report", "feedback", "change-model"],
    modelApiStatusFailed: ["resend", "report", "feedback", "change-model"],
    sessionFailed: ["resend", "report", "feedback"],
    sessionRetryExhausted: ["resend", "report", "feedback"],
    sessionStopFailed: ["resend", "report", "feedback"],
    // Moma 模型异常对照表 16 行（按钮与顺序取自表格「操作」列）
    modelRequestInvalid: ["resend", "feedback", "report", "change-model"],
    modelUnavailable: ["feedback", "report", "change-model"],
    modelGrayUnreleased: ["feedback", "report", "change-model"],
    modelPresetUnavailable: ["feedback", "report", "change-model"],
    modelResourceMissing: ["resend", "feedback", "report", "change-model"],
    contentRejected: ["feedback", "report"],
    accountBalanceInsufficient: ["resend", "feedback", "report"],
    apiKeyQuotaExceeded: ["resend", "feedback", "report"],
    modelProviderUnavailable: ["resend", "feedback", "report"],
    modelResponseTimeout: ["resend", "feedback", "report", "change-model"],
    providerAuth: ["feedback", "report", "change-model"],
    // 4.2.5 T1/T2
    sessionNetworkTimeout: ["network-check", "resend", "report", "feedback"],
    sessionStreamIdleTimeout: ["resend", "report", "feedback"],
    sessionRetryNetworkGate: ["network-check", "resend", "report", "feedback"],
  };
  for (const [id, actions] of Object.entries(srs)) {
    assert.deepEqual(SESSION_FAILURE_CATALOG[id].actions, actions, id);
  }
  // 4.2.7 要求「检测网络」在异常弹窗右下角：它必须是主按钮（目录第一个非上报/反馈动作）。
  for (const id of ["sessionNetworkTimeout", "sessionRetryNetworkGate"]) {
    const primary = SESSION_FAILURE_CATALOG[id].actions.find((action) => action !== "report" && action !== "feedback");
    assert.equal(primary, "network-check", id);
  }
});

test("4.2.2 矩阵按状态码与原文细分", () => {
  assert.equal(classifyMomaError(400, "参数校验失败"), "modelRequestInvalid");
  assert.equal(classifyMomaError(400, "找不到模型 julan-lan"), "modelUnavailable");
  assert.equal(classifyMomaError(401, "请求携带的API Key校验未通过"), "providerAuth");
  assert.equal(classifyMomaError(403, "内容不合规"), "contentRejected");
  assert.equal(classifyMomaError(403, "当前账号余额不足"), "accountBalanceInsufficient");
  assert.equal(classifyMomaError(403, "所用API Key 已达到配额上限"), "apiKeyQuotaExceeded");
  assert.equal(classifyMomaError(403, "当前模型处于灰度发布阶段，暂无访问权限"), "modelGrayUnreleased");
  assert.equal(classifyMomaError(403, "预设配置 [p] 不是上线状态"), "modelPresetUnavailable");
  assert.equal(classifyMomaError(404, "预设配置不存在"), "modelResourceMissing");
  assert.equal(classifyMomaError(422, "Request is unprocessable"), "modelResponseTimeout");
  assert.equal(classifyMomaError(429, "请求已超过帐户模型 TPM 限制"), "modelTpmLimited");
  assert.equal(classifyMomaError(429, "请求已超过帐户模型 RPM 限制"), "modelRpmLimited");
  assert.equal(classifyMomaError(503, "所有指定模型均无可用供应商"), "modelProviderUnavailable");
  assert.equal(classifyMomaError(504, "请求供应商模型超时"), "modelResponseTimeout");
  assert.equal(classifyMomaError(429, "too many requests"), null);
  assert.equal(classifyMomaError(400, "unexpected"), null);
  assert.equal(classifyMomaError(null, "参数校验失败"), null);
});

// 直接 429 分类与会话重试耗尽路径共用这一份措辞判据（retry 状态没有状态码，
// 只能按原文还原身份）；正则改动会同时影响两条路径，所以单独锁定一组断言。
test("429 措辞判据独立导出：TPM/RPM 细分，其余交给调用方", () => {
  assert.equal(rateLimitIdentityForMessage("请求已超过帐户模型 TPM (Tokens Per Minute) 限制"), "modelTpmLimited");
  assert.equal(rateLimitIdentityForMessage("请求已超过帐户模型 RPM (Requests Per Minute) 限制"), "modelRpmLimited");
  assert.equal(rateLimitIdentityForMessage("tokens per minute limit exceeded"), "modelTpmLimited");
  assert.equal(rateLimitIdentityForMessage("requests per minute limit exceeded"), "modelRpmLimited");
  assert.equal(rateLimitIdentityForMessage("too many requests"), null);
  assert.equal(rateLimitIdentityForMessage(""), null);
  assert.equal(rateLimitIdentityForMessage(null), null);
  assert.equal(rateLimitIdentityForMessage(undefined), null);
});

test("异常归因来源：客户端判定/观测归 client，上游错误响应归 upstream", () => {
  for (const id of [
    "sessionUserStopped",
    "sessionPermissionTimeout",
    "sessionNetworkTimeout",
    "sessionRetryNetworkGate",
    "modelStreamIdleTimeout",
    "networkUnreachable",
    "sessionRetryExhausted",
  ]) {
    assert.equal(sessionFailureOrigin(id), "client", id);
  }
  for (const id of [
    "modelRequestInvalid",
    "providerAuth",
    "accountBalanceInsufficient",
    "modelTpmLimited",
    "modelApiStatusFailed",
    "contextOverflow",
  ]) {
    assert.equal(sessionFailureOrigin(id), "upstream", id);
  }
  assert.equal(sessionFailureOrigin("no.such.identity"), "upstream");
});

const validContext = {
  schema: FEEDBACK_EXCEPTION_CONTEXT_SCHEMA,
  sessionId: "ses_abc123",
  workspaceId: "ws-001",
  turnKey: "msg_009",
  state: "failure",
  identity: "modelApiStatusFailed",
  code: "MW104030001",
  traceId: "1f0c2d3e-4a5b-6c7d-8e9f-0a1b2c3d4e5f",
  httpStatus: 502,
  retryAttempt: 2,
  occurredAt: 1761600000000,
};

test("异常现场片段：白名单字段原样收敛，多余字段与调用方 origin 被丢弃/重算", () => {
  const normalized = normalizeFeedbackExceptionContext({
    ...validContext,
    origin: "client",
    cause: "上游返回 502",
    nested: { leaked: true },
  });
  assert.deepEqual(normalized, {
    ...validContext,
    origin: "upstream",
  });
  assert.ok(Object.isFrozen(normalized));
});

test("异常现场片段：可选字段缺省为 null，中止身份归 client", () => {
  const normalized = normalizeFeedbackExceptionContext({
    ...validContext,
    state: "abort",
    identity: "sessionUserStopped",
    code: null,
    traceId: null,
    httpStatus: undefined,
    retryAttempt: undefined,
  });
  assert.equal(normalized?.code, null);
  assert.equal(normalized?.traceId, null);
  assert.equal(normalized?.httpStatus, null);
  assert.equal(normalized?.retryAttempt, null);
  assert.equal(normalized?.origin, "client");
});

test("异常现场片段：必填字段或可选取值不合法时整段拒绝（BR-12 终止上报）", () => {
  const cases = [
    { ...validContext, schema: "other/v1" },
    { ...validContext, schema: undefined },
    { ...validContext, sessionId: "" },
    { ...validContext, workspaceId: "ws 001" },
    { ...validContext, turnKey: "msg\n009" },
    { ...validContext, state: "failed" },
    { ...validContext, identity: "model-api-status-failed" },
    { ...validContext, code: "mw104030001" },
    { ...validContext, traceId: "trace with space" },
    { ...validContext, httpStatus: 99 },
    { ...validContext, httpStatus: "502" },
    { ...validContext, retryAttempt: -1 },
    { ...validContext, retryAttempt: 1.5 },
    { ...validContext, occurredAt: 0 },
    { ...validContext, occurredAt: "1761600000000" },
    null,
    "not-an-object",
  ];
  for (const value of cases) {
    assert.equal(normalizeFeedbackExceptionContext(value), null, JSON.stringify(value));
  }
});
