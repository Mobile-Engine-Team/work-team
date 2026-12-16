import assert from "node:assert/strict";
import test from "node:test";

import {
  ABORT_MARK_TTL_MS,
  GATEWAY_MEMORY_CURATION_REQ_PROMPT,
  GATEWAY_REQ_PROMPT_MAX_CHARS,
  REPORT_APP_TYPE,
  REPORT_SUCCESS_BUSINESS_CODE,
  classifyReportResponse,
  deriveReportQaStatus,
  isGeneratedReportSessionTitle,
  parseAbortMark,
  parseReportBusinessCode,
  previewReportSessionTitle,
  sumReportTokens,
  truncateGatewayReqPrompt,
} from "./reporting.mjs";

test("占位标题指纹：New session - 可解析时间戳判占位，fork 后缀容忍", () => {
  assert.equal(isGeneratedReportSessionTitle("New session - 2026-09-03T02:05:22.107Z"), true);
  assert.equal(isGeneratedReportSessionTitle("New session - 2026-09-03T02:05:22.107Z (fork #2)"), true);
  assert.equal(isGeneratedReportSessionTitle(" New session - 2026-09-03T02:05:22.107Z "), true);
});

test("非占位标题：真实标题/非时间戳后缀/空值均不判占位", () => {
  assert.equal(isGeneratedReportSessionTitle("你是谁"), false);
  assert.equal(isGeneratedReportSessionTitle("New session - 不是时间戳"), false);
  assert.equal(isGeneratedReportSessionTitle(""), false);
  assert.equal(isGeneratedReportSessionTitle(undefined), false);
});

test("首条用户消息预览：空白归一 + 50 字符截断加省略号", () => {
  assert.equal(previewReportSessionTitle("  你是谁  "), "你是谁");
  assert.equal(previewReportSessionTitle("一\n二\t三"), "一 二 三");
  assert.equal(previewReportSessionTitle("字".repeat(60)), `${"字".repeat(50)}...`);
  assert.equal(previewReportSessionTitle("字".repeat(50)), "字".repeat(50));
  assert.equal(previewReportSessionTitle(""), "");
  assert.equal(previewReportSessionTitle(undefined), "");
});

test("信封 appType 固定取值常量：MobileWork（不再按代码行派生编码态）", () => {
  assert.equal(REPORT_APP_TYPE, "MobileWork");
});

test("网关 x-req-prompt：100 字截断、去首尾空白、按码点不劈开代理对", () => {
  assert.equal(GATEWAY_REQ_PROMPT_MAX_CHARS, 100);
  assert.equal(GATEWAY_MEMORY_CURATION_REQ_PROMPT, "MobileWork记忆整理");
  assert.equal(truncateGatewayReqPrompt("  你是谁  "), "你是谁");
  assert.equal(truncateGatewayReqPrompt("字".repeat(120)), "字".repeat(100));
  assert.equal(truncateGatewayReqPrompt("字".repeat(100)), "字".repeat(100));
  assert.equal(truncateGatewayReqPrompt("😀".repeat(120)), "😀".repeat(100));
  assert.equal(truncateGatewayReqPrompt(undefined), "");
  assert.equal(truncateGatewayReqPrompt(""), "");
});

test("五桶求和：含缓存读写，空值按 0 计", () => {
  assert.equal(
    sumReportTokens({ input: 10, output: 20, reasoning: 30, cacheRead: 40, cacheWrite: 50 }),
    150,
  );
  assert.equal(sumReportTokens({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }), 0);
  assert.equal(sumReportTokens(null), 0);
  assert.equal(sumReportTokens(undefined), 0);
});

const ZERO_BUCKETS = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
const USED_BUCKETS = { input: 10, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0 };

test("qaStatus：中止按标记分档——有效标记=用户停止 stop，无标记=引擎内部中止 timeout", () => {
  assert.equal(
    deriveReportQaStatus({ errorName: "MessageAbortedError", userStopped: true, tokens: USED_BUCKETS }),
    "stop",
  );
  assert.equal(
    deriveReportQaStatus({ errorName: "MessageAbortedError", userStopped: false, tokens: USED_BUCKETS }),
    "timeout",
  );
});

test("qaStatus：任何非中止错误名都是 fail，不按名单放行", () => {
  for (const errorName of [
    "APIError",
    "ProviderAuthError",
    "ContextOverflowError",
    "MessageOutputLengthError",
    "StructuredOutputError",
    "UnknownError",
    "未来新增的错误名",
  ]) {
    assert.equal(deriveReportQaStatus({ errorName, finish: "stop", tokens: USED_BUCKETS }), "fail", errorName);
  }
});

test("qaStatus：引擎静默失败（无 error/finish 且五桶全 0）→ timeout", () => {
  assert.equal(deriveReportQaStatus({ finish: undefined, tokens: ZERO_BUCKETS }), "timeout");
  assert.equal(deriveReportQaStatus({ tokens: ZERO_BUCKETS }), "timeout");
  // 有 finish 说明正常收尾；有任一桶非 0 说明确实产出过——都不算静默失败。
  assert.equal(deriveReportQaStatus({ finish: "stop", tokens: ZERO_BUCKETS }), "success");
  assert.equal(deriveReportQaStatus({ tokens: { ...ZERO_BUCKETS, cacheRead: 1 } }), "success");
});

test("qaStatus：无错误且有产出 → success；无 finish 且无 token 数据 = 静默失败形态 → timeout", () => {
  assert.equal(deriveReportQaStatus({ finish: "stop", tokens: USED_BUCKETS }), "success");
  // 静默失败与「什么都没拿到」在引擎帧上不可区分，同一归 timeout（与插件原语义一致）。
  assert.equal(deriveReportQaStatus(undefined), "timeout");
  assert.equal(deriveReportQaStatus({}), "timeout");
});

test("中止标记：reason/at/有效期三者齐备才算有效（过期按无标记）", () => {
  const now = 1_700_000_000_000;
  assert.deepEqual(parseAbortMark({ reason: "stop", at: now - 1_000 }, now), { at: now - 1_000 });
  // 边界：刚好到期仍算有效（超出一毫秒才过期）。
  assert.deepEqual(
    parseAbortMark({ reason: "stop", at: now - ABORT_MARK_TTL_MS }, now),
    { at: now - ABORT_MARK_TTL_MS },
  );
  assert.equal(parseAbortMark({ reason: "stop", at: now - ABORT_MARK_TTL_MS - 1 }, now), null);
});

test("中止标记：形状不对一律 null（缺失/损坏/伪造都不会被当作用户停止）", () => {
  const now = 1_700_000_000_000;
  for (const payload of [
    null,
    undefined,
    "stop",
    42,
    [],
    {},
    { reason: "stop" },
    { at: now },
    { reason: "other", at: now },
    { reason: "stop", at: 0 },
    { reason: "stop", at: -1 },
    { reason: "stop", at: "1700000000000" },
    { reason: "stop", at: Number.NaN },
    { reason: "stop", at: Number.POSITIVE_INFINITY },
  ]) {
    assert.equal(parseAbortMark(payload, now), null, JSON.stringify(payload));
  }
});

/* ---------------- 出站应答判定（成功 / 可重试 / 永久无效） ---------------- */

const OK_BODY = JSON.stringify({
  code: 200,
  msg: "批量数据上报成功",
  data: { totalEventCount: 1, successMsgIdList: ["msg_1"] },
});

test("出站判定：成功 = HTTP 2xx 且业务码 200", () => {
  assert.equal(REPORT_SUCCESS_BUSINESS_CODE, 200);
  assert.deepEqual(classifyReportResponse({ status: 200, body: OK_BODY }), {
    outcome: "success",
    businessCode: 200,
    reason: "business 200",
  });
  // 字符串业务码同样认（平台换壳不改判据）。
  assert.equal(classifyReportResponse({ status: 200, body: '{"code":"200"}' }).outcome, "success");
});

test("出站判定：HTTP 200 装业务码 401/403 判可重试（凭据空窗不能当成功丢掉）", () => {
  const body = JSON.stringify({ code: 401, message: "暂未登录或token已经过期", transId: "t1" });
  assert.deepEqual(classifyReportResponse({ status: 200, body }), {
    outcome: "retryable",
    businessCode: 401,
    reason: "business 401",
  });
  assert.equal(classifyReportResponse({ status: 200, body: '{"code":403}' }).outcome, "retryable");
});

test("出站判定：业务码分档——限流/5xx 可重试，其余 4xx 永久无效", () => {
  for (const code of [408, 425, 429, 500, 503]) {
    assert.equal(
      classifyReportResponse({ status: 200, body: JSON.stringify({ code }) }).outcome,
      "retryable",
      `business ${code} 应可重试`,
    );
  }
  for (const code of [400, 404, 409, 422]) {
    assert.equal(
      classifyReportResponse({ status: 200, body: JSON.stringify({ code }) }).outcome,
      "permanent",
      `business ${code} 应永久无效`,
    );
  }
});

test("出站判定：HTTP 状态分档与清扫原有口径一致", () => {
  for (const status of [408, 425, 429, 500, 503, 302]) {
    assert.equal(classifyReportResponse({ status }).outcome, "retryable", `http ${status}`);
  }
  for (const status of [400, 401, 403, 404, 422]) {
    assert.equal(classifyReportResponse({ status }).outcome, "permanent", `http ${status}`);
  }
});

test("出站判定：取不到业务码（非 JSON / 空体 / 网关兜底页）判可重试，不算成功", () => {
  const verdicts = [
    classifyReportResponse({ status: 200, body: "<!doctype html><html>portal</html>" }),
    classifyReportResponse({ status: 200, body: "" }),
    classifyReportResponse({ status: 200, body: undefined }),
    classifyReportResponse({ status: 204 }),
    classifyReportResponse({ status: 200, body: "{}" }),
  ];
  for (const verdict of verdicts) {
    assert.equal(verdict.outcome, "retryable");
    assert.equal(verdict.businessCode, null);
    assert.equal(verdict.reason, "unparsed body");
  }
});

test("业务码解析：顶层 code 优先，兼容 data.code，非数字取不到", () => {
  assert.equal(parseReportBusinessCode('{"code":401}'), 401);
  assert.equal(parseReportBusinessCode('{"data":{"code":200}}'), 200);
  assert.equal(parseReportBusinessCode('{"code":"425"}'), 425);
  assert.equal(parseReportBusinessCode('{"code":"abc"}'), null);
  assert.equal(parseReportBusinessCode('{"msg":"ok"}'), null);
  assert.equal(parseReportBusinessCode("[1,2]"), null);
  assert.equal(parseReportBusinessCode(undefined), null);
});
