// 钉死会话错误分类契约。
//
// 背景:「Cannot connect to API: Unable to connect. Is the computer able to access
// the url?」这条错误的来源链是 Bun fetch(连接失败,文案无目标地址、无原因)→
// AI SDK provider-utils 的 handleFetchError 包上 `Cannot connect to API: ` 前缀
// → opencode 以 session.error 事件透出。展示层必须把这类错误映射成有指导性的
// 本地化文案(查网络/查 Base URL/查服务端口),而不是通用兜底或英文原文。
//
// 分类口径:有 HTTP 状态码 = 服务返回了错误响应(走 401/429 等);无状态码且
// name 为 APICallError 或 message 带连接失败特征 = 连接失败,再按 cause.code /
// message 里的错误码细分 DNS / 拒绝连接 / 超时 / 通用不可达。

import { expect, test, describe } from "bun:test";
import type { SessionFailureAction } from "@openwork/types/session-failure";
import { sessionFailureDefinition } from "@openwork/types/session-failure";
import { t } from "@/i18n";
import {
  classifySessionError,
  describeSessionError,
  getSessionErrorMessage,
  isUpstreamTokenQuotaExhaustedError,
  isUpstreamTokenQuotaExhaustedMessage,
  resolveRetryStatusPresentation,
  resolveSessionErrorPresentation,
} from "./session-error-classifier";
import {
  describeOpencodeSessionError,
  resolveOpencodeSessionErrorPresentation,
} from "../sync/usechat-adapter";

/** Bun 形态:AI SDK isBunNetworkError 分支,message 只有通用话术,无错误码。 */
function bunConnectError() {
  return {
    name: "APICallError",
    data: { message: "Cannot connect to API: Unable to connect. Is the computer able to access the url?", isRetryable: true },
  };
}

/** Node/undici 形态:TypeError fetch failed 的 cause.message 带底层错误码。 */
function nodeConnectError(causeMessage: string) {
  return {
    name: "APICallError",
    data: { message: `Cannot connect to API: ${causeMessage}`, isRetryable: true },
  };
}

describe("classifySessionError · 网络连接失败", () => {
  test("Bun 通用连接失败(无错误码)→ network-unreachable", () => {
    expect(classifySessionError(bunConnectError()).kind).toBe("network-unreachable");
    expect(describeSessionError(bunConnectError())).toBe(t("app.error_network_unreachable"));
  });

  test("ECONNREFUSED → network-refused", () => {
    expect(classifySessionError(nodeConnectError("connect ECONNREFUSED 127.0.0.1:11434")).kind).toBe("network-refused");
    expect(describeSessionError(nodeConnectError("connect ECONNREFUSED 127.0.0.1:11434"))).toBe(t("app.error_network_refused"));
  });

  test("Bun ConnectionRefused / FailedToOpenSocket(cause.code)→ network-refused", () => {
    const withCause = (code: string) => ({ ...bunConnectError(), cause: { code } });
    expect(classifySessionError(withCause("ConnectionRefused")).kind).toBe("network-refused");
    expect(classifySessionError(withCause("FailedToOpenSocket")).kind).toBe("network-refused");
  });

  test("ENOTFOUND / getaddrinfo → network-dns", () => {
    expect(classifySessionError(nodeConnectError("getaddrinfo ENOTFOUND api.example.com")).kind).toBe("network-dns");
    expect(describeSessionError(nodeConnectError("getaddrinfo ENOTFOUND api.example.com"))).toBe(t("app.error_network_dns"));
  });

  test("ETIMEDOUT / timed out → network-timeout", () => {
    expect(classifySessionError(nodeConnectError("connect ETIMEDOUT 10.0.0.1:443")).kind).toBe("network-timeout");
    expect(describeSessionError(nodeConnectError("The operation timed out"))).toBe(t("app.error_network_timeout"));
  });

  test("Error 实例(AI SDK APICallError 未序列化形态)同样识别", () => {
    const error = Object.assign(
      new Error("Cannot connect to API: Unable to connect. Is the computer able to access the url?"),
      { name: "APICallError" },
    );
    expect(classifySessionError(error).kind).toBe("network-unreachable");
  });

  test("纯字符串 / 浏览器 fetch 失败形态", () => {
    expect(classifySessionError("Cannot connect to API: fetch failed").kind).toBe("network-unreachable");
    expect(classifySessionError("Failed to fetch").kind).toBe("network-unreachable");
    expect(describeSessionError("Failed to fetch")).toBe(t("app.error_network_unreachable"));
  });

  test("带 HTTP 状态码的 APICallError 是『服务返回了错误响应』,归接口失败而非网络类", () => {
    const withStatus = {
      name: "APICallError",
      data: { message: "Internal Server Error", statusCode: 500, isRetryable: true },
    };
    expect(classifySessionError(withStatus).kind).toBe("api-status-failed");
  });
});

describe("classifySessionError · 既有种类回归", () => {
  test("Auto 代理错误响应中的稳定错误码可定位具体失败节点", () => {
    const invalidRequest = {
      name: "APIError",
      data: {
        statusCode: 400,
        responseBody: JSON.stringify({
          error: { code: "MW104010001", message: "messages required" },
        }),
      },
    };
    const targetMissing = {
      name: "APIError",
      data: {
        statusCode: 503,
        responseBody: JSON.stringify({
          error: { code: "MW204011011", message: "target missing" },
        }),
      },
    };

    expect(classifySessionError(invalidRequest).kind).toBe("model-auto-request-invalid");
    expect(resolveSessionErrorPresentation(invalidRequest)?.code).toBe("MW104010001");
    expect(classifySessionError(targetMissing).kind).toBe("model-auto-target-missing");
    expect(resolveSessionErrorPresentation(targetMissing)?.code).toBe("MW204011011");
  });

  test("OpenCode ProviderModelNotFoundError 统一为模型不可用错误码", () => {
    const error = {
      name: "ProviderModelNotFoundError",
      data: { message: "provider/model not found" },
    };
    expect(classifySessionError(error).kind).toBe("model-not-found");
    expect(resolveSessionErrorPresentation(error)?.code).toBe("MW104030001");
    expect(describeSessionError(error)).not.toContain("provider/model not found");
  });

  // 401 细分。上游网关把凭据失效、票据过期、配额耗尽都回成 401，只有措辞能区分；
  // 判据只看 message，识别不出一律落兜底 providerAuth（行为与细分前一致）。
  test("401 / ProviderAuthError → 按措辞细分到四档", () => {
    const invalid = { name: "ProviderAuthError", data: { message: "invalid api key", statusCode: 401 } };
    expect(classifySessionError(invalid).kind).toBe("provider-auth-credential-invalid");
    expect(resolveSessionErrorPresentation(invalid)?.code).toBe("MW101050007");
    expect(resolveSessionErrorPresentation(invalid)?.retryable).toBe(false);
    expect(resolveSessionErrorPresentation(invalid)?.action).toBe("REAUTHENTICATE");

    const expired = { name: "APIError", data: { message: "token has expired", statusCode: 401 } };
    expect(classifySessionError(expired).kind).toBe("provider-auth-credential-expired");
    expect(resolveSessionErrorPresentation(expired)?.code).toBe("MW101050008");
    expect(resolveSessionErrorPresentation(expired)?.action).toBe("RETRY");

    const quota = { name: "APIError", data: { message: "insufficient quota for this request", statusCode: 401 } };
    expect(classifySessionError(quota).kind).toBe("provider-auth-quota");
    expect(resolveSessionErrorPresentation(quota)?.code).toBe("MW101050009");
    expect(resolveSessionErrorPresentation(quota)?.action).toBe("RETRY_LATER");

    // 兜底：措辞识别不出时仍是 provider-auth / MW101050006，不劣化。
    const unknownWording = { name: "APIError", data: { message: "unauthorized", statusCode: 401 } };
    expect(classifySessionError(unknownWording).kind).toBe("provider-auth");
    expect(resolveSessionErrorPresentation(unknownWording)?.code).toBe("MW101050006");
  });

  // quota 的措辞常与另外两档同现，expired 比 invalid 具体——顺序错了会把
  // 「配额耗尽」报成「凭据无效」，把用户支去重填一个没坏的密钥。
  test("401 措辞同现时按 quota → expired → invalid 定档", () => {
    expect(classifySessionError({
      data: { message: "insufficient quota, invalid api key", statusCode: 401 },
    }).kind).toBe("provider-auth-quota");
    expect(classifySessionError({
      data: { message: "invalid api key: the key has expired", statusCode: 401 },
    }).kind).toBe("provider-auth-credential-expired");
  });

  // 复制诊断信息此前除错误码和时间戳外全是 null（2026-08-12 MW101050006 现场），
  // 原因是展示身份丢弃了原始 error。诊断字段必须活着，且必须已脱敏。
  test("会话错误保留脱敏诊断信息", () => {
    const presentation = resolveSessionErrorPresentation({
      name: "ProviderAuthError",
      data: { message: "invalid api key for admin@example.test", statusCode: 401 },
    });
    expect(presentation?.diagnosticMessage).toBeTruthy();
    expect(presentation?.diagnosticMessage).not.toContain("admin@example.test");
    expect(presentation?.domain).toBe("session");
    // 状态码随展示身份带走：卡片与上报片段都靠它区分「有响应」与「连不上」。
    expect(presentation?.httpStatus).toBe(401);
  });

  // 识别不出种类的错误最需要原始成因，兜底身份同样要带诊断。
  test("未识别错误的兜底身份也带诊断", () => {
    const presentation = resolveOpencodeSessionErrorPresentation({
      name: "SomethingNobodyClassifies",
      data: { message: "engine exploded at /Users/noah/config.json" },
    });
    expect(presentation?.id).toBe("sessionFailed");
    expect(presentation?.diagnosticMessage).toBeTruthy();
    expect(presentation?.diagnosticMessage).not.toContain("/Users/noah/config.json");
  });

  test("429 → rate-limit", () => {
    expect(describeSessionError({ name: "APIError", data: { message: "too many requests", statusCode: 429 } })).toBe(t("app.error_rate_limit"));
    expect(resolveSessionErrorPresentation({ name: "APIError", data: { message: "too many requests", statusCode: 429 } })?.code).toBe("MW100033001");
  });

  test("429 + Remaining Quantity → provider-auth-quota（额度耗尽，非纯限流）", () => {
    const withBody = {
      name: "AI_APICallError",
      data: {
        message: "Too Many Requests",
        statusCode: 429,
        responseBody: "{\"error\":\"Too Many Requests, Current Remaining Quantity Only -24382 \"}",
      },
    };
    expect(classifySessionError(withBody).kind).toBe("provider-auth-quota");
    expect(resolveSessionErrorPresentation(withBody)?.code).toBe("MW101050009");

    const flat = {
      name: "APIError",
      data: {
        message: "Too Many Requests: Too Many Requests, Current Remaining Quantity Only -24382",
        statusCode: 429,
      },
    };
    expect(classifySessionError(flat).kind).toBe("provider-auth-quota");
  });

  test("isUpstreamTokenQuotaExhaustedMessage 识别网关额度原文", () => {
    expect(isUpstreamTokenQuotaExhaustedMessage(
      "Too Many Requests: Too Many Requests, Current Remaining Quantity Only -24382",
    )).toBe(true);
    expect(isUpstreamTokenQuotaExhaustedMessage("Too Many Requests")).toBe(false);
    expect(isUpstreamTokenQuotaExhaustedMessage("fetch failed")).toBe(false);
  });

  test("isUpstreamTokenQuotaExhaustedError 扫描 responseBody", () => {
    expect(isUpstreamTokenQuotaExhaustedError({
      name: "AI_APICallError",
      data: {
        message: "Too Many Requests",
        statusCode: 429,
        responseBody: "{\"error\":\"Too Many Requests, Current Remaining Quantity Only -1 \"}",
      },
    })).toBe(true);
    expect(isUpstreamTokenQuotaExhaustedError({
      name: "APIError",
      data: { message: "Too Many Requests", statusCode: 429 },
    })).toBe(false);
  });

  test("ContextOverflowError 与 message 特征 → context-overflow", () => {
    expect(classifySessionError({ name: "ContextOverflowError", data: { message: "boom" } }).kind).toBe("context-overflow");
    expect(classifySessionError({ name: "BadRequestError", data: { message: "maximum context length exceeded", statusCode: 400 } }).kind).toBe("context-overflow");
  });
  test("CompactionBlockedError 展示为压缩失败，不吞成可恢复超限", () => {
    const error = { name: "CompactionBlockedError", data: { message: "多次压缩恢复后请求仍超出模型容量，已停止重试。请缩短输入、减少工具或开启新会话。" } };
    expect(classifySessionError(error).kind).toBe("compaction-failed");
    expect(describeSessionError(error)).toBe(t("app.error_compaction_failed"));
    expect(resolveSessionErrorPresentation(error)?.code).toBe("MW204015003");
  });

  // 国内 OpenAI 兼容网关(如九天)只回 400 + "找不到模型: xxx",没有
  // ProviderModelNotFoundError name,也未带 MW 错误码——按 message 特征归一,
  // 避免误吞成通用兜底 sessionFailed。
  test("400 模型不存在 → model-not-found", () => {
    const chinese = { name: "APIError", data: { message: "找不到模型: jiutian-lan-35b", statusCode: 400 } };
    expect(classifySessionError(chinese).kind).toBe("model-not-found");
    expect(resolveSessionErrorPresentation(chinese)?.code).toBe("MW104030001");
  });

  // Moma 对照表第 4/6/9 行：同为「模型资源不存在」，但场景不同、文案不同、404 带重试。
  test("403 灰度 / 预设未上线 / 404 资源不存在 → 三种细分身份", () => {
    const gray = { name: "APIError", data: { message: "当前模型处于灰度发布阶段，暂无访问权限", statusCode: 403 } };
    expect(classifySessionError(gray).kind).toBe("model-gray-unreleased");
    expect(resolveSessionErrorPresentation(gray)?.code).toBe("MW104030005");

    const preset = { name: "APIError", data: { message: "预设配置 [p] 不是上线状态，禁止使用", statusCode: 403 } };
    expect(classifySessionError(preset).kind).toBe("model-preset-unavailable");
    expect(resolveSessionErrorPresentation(preset)?.code).toBe("MW104030006");

    const missing = { name: "APIError", data: { message: "预设配置 [p] 不存在或已被删除", statusCode: 404 } };
    expect(classifySessionError(missing).kind).toBe("model-resource-missing");
    expect(resolveSessionErrorPresentation(missing)?.code).toBe("MW104030007");

    // 404 的状态码优先于原文措辞：即使原文是 model not found 也按资源不存在处理。
    const english404 = { name: "APIError", data: { message: "model not found: some-model", statusCode: 404 } };
    expect(classifySessionError(english404).kind).toBe("model-resource-missing");
    expect(resolveSessionErrorPresentation(english404)?.code).toBe("MW104030007");
  });

  test("abort → aborted", () => {
    expect(describeSessionError({ name: "MessageAbortedError", data: { message: "Aborted" } })).toBe(t("session.run_aborted"));
    expect(describeSessionError(new DOMException("Aborted", "AbortError"))).toBe(t("session.run_aborted"));
    expect(resolveSessionErrorPresentation(new DOMException("Aborted", "AbortError"))).toBeNull();
  });

  test("识别不了的错误回 fallback,不吞调用方给的兜底", () => {
    expect(describeSessionError({ name: "UnknownError", data: { message: "boom" } }, "自定义兜底")).toBe("自定义兜底");
    expect(describeSessionError(undefined)).toBe(t("app.error_session_failed"));
  });

  test("识别层仍能取到原始 message(与展示层分离)", () => {
    expect(getSessionErrorMessage(bunConnectError())).toBe("Cannot connect to API: Unable to connect. Is the computer able to access the url?");
  });
});

describe("describeOpencodeSessionError 委托", () => {
  test("网络错误经 usechat-adapter 旧入口同样得到网络文案", () => {
    expect(describeOpencodeSessionError(bunConnectError())).toBe(t("app.error_network_unreachable"));
  });

  test("非网络错误仍回通用兜底", () => {
    expect(describeOpencodeSessionError({ name: "UnknownError", data: { message: "boom" } })).toBe(t("app.error_session_failed"));
  });
});

/**
 * Moma 模型异常对照表（20261103）的 16 行契约。
 * 原文逐字取自表格 E 列，标题取 F 列，按钮取 H 列；改表必须同时改这里。
 */
describe("Moma 模型异常对照表 16 行", () => {
  type Presentation = NonNullable<ReturnType<typeof resolveSessionErrorPresentation>>;
  const rows: Array<{
    n: number;
    status: number;
    message: string;
    id: Presentation["id"];
    code: Presentation["code"];
    title: string;
    actions: readonly SessionFailureAction[];
  }> = [
    { n: 1, status: 400, message: "参数校验失败", id: "modelRequestInvalid", code: "MW104010002", title: "模型参数错误", actions: ["resend", "feedback", "report", "change-model"] },
    { n: 2, status: 400, message: "找不到模型 fake-model", id: "modelUnavailable", code: "MW104030001", title: "模型资源不存在", actions: ["feedback", "report", "change-model"] },
    { n: 3, status: 401, message: "请求携带的API Key校验未通过", id: "providerAuth", code: "MW101050006", title: "模型认证失败", actions: ["feedback", "report", "change-model"] },
    { n: 4, status: 403, message: "当前模型处于灰度发布阶段，暂无访问权限", id: "modelGrayUnreleased", code: "MW104030005", title: "模型资源不存在", actions: ["feedback", "report", "change-model"] },
    { n: 5, status: 403, message: "内容不合规", id: "contentRejected", code: "MW104050018", title: "内容审核未通过", actions: ["feedback", "report"] },
    { n: 6, status: 403, message: "预设配置 [preset_id] 不是上线状态，禁止使用", id: "modelPresetUnavailable", code: "MW104030006", title: "模型资源不存在", actions: ["feedback", "report", "change-model"] },
    { n: 7, status: 403, message: "当前账号余额不足", id: "accountBalanceInsufficient", code: "MW104050019", title: "积分余额不足", actions: ["resend", "feedback", "report"] },
    { n: 8, status: 403, message: "所用API Key 已达到配额上限", id: "apiKeyQuotaExceeded", code: "MW104050020", title: "模型使用超限", actions: ["resend", "feedback", "report"] },
    { n: 9, status: 404, message: "预设配置 [preset_id] 不存在或已被删除", id: "modelResourceMissing", code: "MW104030007", title: "模型资源不存在", actions: ["resend", "feedback", "report", "change-model"] },
    { n: 10, status: 422, message: "Request is unprocessable, try to set stream: true .", id: "modelResponseTimeout", code: "MW104032004", title: "模型响应超时", actions: ["resend", "feedback", "report", "change-model"] },
    { n: 11, status: 429, message: "请求已超过帐户模型 TPM (Tokens Per Minute) 限制,请稍后重试", id: "modelTpmLimited", code: "MW100033002", title: "模型用量超限", actions: ["resend", "feedback", "report", "change-model"] },
    { n: 12, status: 429, message: "请求已超过帐户模型 RPM (Requests Per Minute) 限制,请稍后重试", id: "modelRpmLimited", code: "MW100033003", title: "模型请求超限", actions: ["resend", "feedback", "report", "change-model"] },
    { n: 13, status: 503, message: "所有指定模型均无可用供应商", id: "modelProviderUnavailable", code: "MW104030004", title: "模型服务暂不可用", actions: ["resend", "feedback", "report"] },
    { n: 14, status: 503, message: "There is no available model provider that meets your routing requirements", id: "modelProviderUnavailable", code: "MW104030004", title: "模型服务暂不可用", actions: ["resend", "feedback", "report"] },
    { n: 15, status: 503, message: "没有可用的供应商，请检查配置或参数设置", id: "modelProviderUnavailable", code: "MW104030004", title: "模型服务暂不可用", actions: ["resend", "feedback", "report"] },
    { n: 16, status: 504, message: "请求供应商模型超时", id: "modelResponseTimeout", code: "MW104032004", title: "模型响应超时", actions: ["resend", "feedback", "report", "change-model"] },
  ];

  for (const row of rows) {
    test(`第 ${row.n} 行：${row.status} ${row.message}`, () => {
      const error = { name: "APIError", data: { message: row.message, statusCode: row.status } };
      const presentation = resolveSessionErrorPresentation(error);
      expect(presentation?.id).toBe(row.id);
      expect(presentation?.code).toBe(row.code);
      expect(presentation?.title).toBe(row.title);
      expect(sessionFailureDefinition(row.id).actions).toEqual(row.actions);
    });
  }
});

/**
 * 重试耗尽路径的身份还原：引擎 retry 状态只有 message、没有状态码，
 * 只能按 429 专属措辞把额度耗尽 / TPM/RPM 认回来；识别不出必须返回 null 交给通用呈现。
 */
describe("resolveRetryStatusPresentation（retry 状态原文 → 429 身份）", () => {
  test("TPM 原文 → 模型用量超限", () => {
    const message = "请求已超过帐户模型 TPM (Tokens Per Minute) 限制,请稍后重试";
    const presentation = resolveRetryStatusPresentation(message);
    expect(presentation?.id).toBe("modelTpmLimited");
    expect(presentation?.code).toBe("MW100033002");
    expect(presentation?.title).toBe("模型用量超限");
    expect(presentation?.httpStatus).toBe(429);
    expect(presentation?.diagnosticMessage).toBe(message);
  });

  test("RPM 原文 → 模型请求超限", () => {
    const presentation = resolveRetryStatusPresentation(
      "请求已超过帐户模型 RPM (Requests Per Minute) 限制,请稍后重试",
    );
    expect(presentation?.id).toBe("modelRpmLimited");
    expect(presentation?.code).toBe("MW100033003");
    expect(presentation?.title).toBe("模型请求超限");
  });

  test("英文措辞同样识别", () => {
    expect(resolveRetryStatusPresentation("tokens per minute limit exceeded")?.id).toBe("modelTpmLimited");
    expect(resolveRetryStatusPresentation("requests per minute limit exceeded")?.id).toBe("modelRpmLimited");
  });

  test("额度耗尽原文优先于限流措辞 → 模型提供商额度不足", () => {
    // 网关的额度耗尽 429 常写成「…额度不足，请求已被限制」，同时命中 RPM 正则；
    // 直接 429 分类先判额度，重试路径必须同序，否则会误报成限流卡。
    const presentation = resolveRetryStatusPresentation("当前剩余 token 额度不足，请求已被限制");
    expect(presentation?.id).toBe("providerAuthQuotaExhausted");
    expect(presentation?.code).toBe("MW101050009");
    expect(presentation?.httpStatus).toBe(429);
  });

  test("非限流原文 / 空值 → null，交给通用「连接重试失败」", () => {
    expect(resolveRetryStatusPresentation("upstream connect error")).toBeNull();
    expect(resolveRetryStatusPresentation("参数校验失败")).toBeNull();
    expect(resolveRetryStatusPresentation("")).toBeNull();
    expect(resolveRetryStatusPresentation("   ")).toBeNull();
    expect(resolveRetryStatusPresentation(null)).toBeNull();
    expect(resolveRetryStatusPresentation(undefined)).toBeNull();
  });
});
