import { t } from "@/i18n";
import {
  resolveMobileWorkError,
  MobileWorkPresentationError,
  parseMobileWorkErrorMetadata,
  resolveMobileWorkBoundaryError,
  withDiagnosticMetadata,
  type MobileWorkError,
  type MobileWorkErrorId,
} from "../../shared/errors/mobilework-error";
import { safeStringify } from "../../../../app/utils";
import { modelErrorIdFromCode, isUpstreamTokenQuotaExhaustedMessage } from "@openwork/types/model-errors";
import { classifyMomaError, rateLimitIdentityForMessage } from "@openwork/types/session-failure";

/**
 * 会话错误分类器：所有面向用户的会话/模型错误展示面（聊天气泡、会话错误条、
 * 发送失败 toast、记忆生成、自动化任务、模型测试连接）统一从这里取「分类 →
 * 本地化文案」，新增错误种类只改这一个文件。
 *
 * 识别（classifySessionError）与展示（describeSessionError）分离：识别看原始
 * name/message/status/cause，展示绝不输出 provider 原始英文细节——那些对非技术
 * 用户是噪音，原始细节经脱敏后放在可展开的诊断信息中。
 */

function recordValue(value: unknown, key: string) {
  if (!value || typeof value !== "object") return undefined;
  return (value as Record<string, unknown>)[key];
}

/** opencode 归一化后的错误对象：message/name 可能挂在自身、data、cause 或 cause.data 上。 */
export function errorRecords(error: unknown): unknown[] {
  if (!error || typeof error !== "object") return [];
  const data = recordValue(error, "data");
  const cause = recordValue(error, "cause");
  const causeData = recordValue(cause, "data");
  return [error, data, cause, causeData].filter(Boolean);
}

export function firstStringValue(records: unknown[], keys: string[]) {
  for (const record of records) {
    for (const key of keys) {
      const value = recordValue(record, key);
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

export function firstNumberValue(records: unknown[], keys: string[]) {
  for (const record of records) {
    for (const key of keys) {
      const value = recordValue(record, key);
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
  }
  return null;
}

function mobileWorkCodeFromValue(value: unknown, depth = 0): string | null {
  if (depth > 4) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^MW\d{9}$/.test(trimmed)) return trimmed;
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try {
      return mobileWorkCodeFromValue(JSON.parse(trimmed), depth + 1);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;

  for (const key of ["code", "errorCode"]) {
    const candidate = recordValue(value, key);
    if (typeof candidate === "string" && /^MW\d{9}$/.test(candidate.trim())) {
      return candidate.trim();
    }
  }
  for (const key of ["error", "responseBody", "body", "data"]) {
    const code = mobileWorkCodeFromValue(recordValue(value, key), depth + 1);
    if (code) return code;
  }
  return null;
}

function mobileWorkModelErrorId(records: unknown[]) {
  for (const record of records) {
    const code = mobileWorkCodeFromValue(record);
    if (!code) continue;
    const id = modelErrorIdFromCode(code);
    if (id) return id;
  }
  return null;
}

/**
 * 提取错误的原始 message,供**逻辑识别**用(MAF 拒答话术比对、断连恢复判定、
 * 错误分类等)。与展示层 describeSessionError 严格分离:识别需要原文,展示绝不出现原文。
 */
export function getSessionErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message.trim() || null;
  if (typeof error === "string") return error.trim() || null;
  return firstStringValue(errorRecords(error), ["message", "detail", "reason", "error"]);
}

/**
 * opencode 附件读取失败（read-miss）的 session.error 特征。
 *
 * v1.16.x 引擎在创建用户消息时读取 file part 失败：发布 session.error 之后，会把
 * 「Read tool failed to read …」合成文本注入对话并**继续本轮**——模型能看到错误原文
 * 与「Did you mean one of these?」建议并自行恢复，本轮不终止。其余 session.error
 * 发布点（Agent/Command/Model not found 等）发布后随即 throw 终结本轮，消息特征
 * 不同；模型/工具自身的 read 失败落 tool part error，也不产生 session.error。因此
 * 「File not found:」开头的 session.error 可安全视为非致命通知。
 *
 * 现场：2026-09-30 ck-20260820-1033。正文路径 `D:\0 RPA产品运营\…` 含空格被截断成
 * `D:\0` 附加为附件，引擎读不到 → 渲染层把会话标成失败（MW103050001），而引擎仍在
 * 执行，UI 与引擎状态分裂。
 */
export function isAttachmentReadMissMessage(message: string | null): boolean {
  return message !== null && /^file not found:/i.test(message);
}

// Aborts arrive as `{ name: "MessageAbortedError", data: { message: "Aborted" } }`
// (or a bare "Aborted"/AbortError). That generic message would otherwise shadow a
// clear, localized label — so we detect aborts up front and surface a friendly one.
const ABORT_MESSAGE_PATTERN = /^abort(ed)?$/i;

export function isAbortError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.name === "AbortError" || ABORT_MESSAGE_PATTERN.test(error.message.trim());
  }
  if (typeof error === "string") return ABORT_MESSAGE_PATTERN.test(error.trim());
  const records = errorRecords(error);
  if (firstStringValue(records, ["name", "type"]) === "MessageAbortedError") return true;
  const message = firstStringValue(records, ["message", "detail", "reason", "error"]);
  return message ? ABORT_MESSAGE_PATTERN.test(message.trim()) : false;
}

// 各 provider 的上下文溢出报错没有统一形状:opencode 自己落 ContextOverflowError,
// 但多数 OpenAI 兼容网关(DeepSeek/火山/Kimi 等)只回 400 BadRequestError + 一段
// 英文说明。按 message 特征归一到同一条本地话术。
const CONTEXT_OVERFLOW_MESSAGE_PATTERN =
  /maximum context length|context[_ ]length[_ ]exceeded|prompt is too long|context window/i;

// Provider 认证失败的措辞分档。上游网关（尤其国内 OpenAI 兼容网关）把凭据失效、
// 票据过期、配额耗尽都回成 401，统一说「请检查凭据」会把用户支去查一个没坏的东西。
//
// 判据只看措辞，不看状态码：401 本身不携带这个区分。识别不出一律落兜底
// providerAuth，行为与细分前完全一致——分档只做增量信息，不承担正确性。
//
// 顺序敏感（见 classifyProviderAuthKind）：quota 的措辞常与另外两档同现
// （"insufficient quota, invalid key"），expired 比 invalid 具体（"api key expired"
// 两者都能命中），故 quota → expired → invalid。
const PROVIDER_QUOTA_MESSAGE_PATTERN =
  /quota|insufficient (balance|credit|fund)|exceeded your current|billing|arrearage|欠费|余额不足|配额/i;
const PROVIDER_CREDENTIAL_EXPIRED_MESSAGE_PATTERN =
  /expired|expire[ds]?[ _-]?(at|token|key|credential)|token has expired|已过期|失效/i;
const PROVIDER_CREDENTIAL_INVALID_MESSAGE_PATTERN =
  /invalid[ _-]?(api[ _-]?key|token|credential|authorization)|incorrect api key|api key not found|no api key|missing (api[ _-]?key|credential)|无效的?(密钥|凭据)|密钥错误/i;

// 模型不存在的措辞：opencode 自己落 ProviderModelNotFoundError,但国内 OpenAI 兼容
// 网关(如九天)只回 400 + 「找不到模型: xxx」/ "model not found"。按 message 特征
// 归一到同一条注册表身份(modelUnavailable)。措辞刻意要求 model/模型 与 not found/
// 找不到 同现,避免误吞 "api key not found" 这类认证错误。
const MODEL_NOT_FOUND_MESSAGE_PATTERN =
  /找不到模型|模型不存在|model[ _-]?not[ _-]?found|no such model|model does not exist|model is not (available|supported)/i;

/** 认证失败措辞的细分。识别不出返回兜底 kind，调用方无需再判空。 */
function classifyProviderAuthKind(message: string | null): SessionErrorKind {
  if (!message) return "provider-auth";
  if (PROVIDER_QUOTA_MESSAGE_PATTERN.test(message)) return "provider-auth-quota";
  if (PROVIDER_CREDENTIAL_EXPIRED_MESSAGE_PATTERN.test(message)) return "provider-auth-credential-expired";
  if (PROVIDER_CREDENTIAL_INVALID_MESSAGE_PATTERN.test(message)) return "provider-auth-credential-invalid";
  return "provider-auth";
}

export { isUpstreamTokenQuotaExhaustedMessage } from "@openwork/types/model-errors";

/**
 * 结构化错误判定：message + responseBody 一并扫描。
 * 网关常把细节放在 `responseBody: {"error":"…Remaining Quantity…"}`，
 * 顶层 message 只剩 "Too Many Requests"。
 */
export function isUpstreamTokenQuotaExhaustedError(error: unknown): boolean {
  if (isUpstreamTokenQuotaExhaustedMessage(getSessionErrorMessage(error))) return true;
  for (const record of errorRecords(error)) {
    for (const key of ["responseBody", "body"]) {
      const raw = recordValue(record, key);
      if (typeof raw === "string" && isUpstreamTokenQuotaExhaustedMessage(raw)) return true;
    }
  }
  return false;
}

export type SessionErrorKind =
  | "aborted"
  | "model-auto-request-invalid"
  | "model-auto-target-missing"
  | "model-not-found"
  | "model-gray-unreleased"
  | "model-preset-unavailable"
  | "model-resource-missing"
  | "model-request-invalid"
  | "content-rejected"
  | "balance-insufficient"
  | "api-key-quota"
  | "provider-unavailable"
  | "model-response-timeout"
  | "tpm-limited"
  | "rpm-limited"
  | "api-status-failed"
  | "provider-auth-credential-invalid"
  | "provider-auth-credential-expired"
  | "provider-auth-quota"
  | "provider-auth"
  | "rate-limit"
  | "context-overflow"
  | "compaction-failed"
  | "output-length"
  | "structured-output"
  | "network-dns"
  | "network-refused"
  | "network-timeout"
  | "network-unreachable"
  | "unknown";

export interface SessionErrorClassification {
  kind: SessionErrorKind;
  /** HTTP 状态码（有响应时），连接失败（无响应）为 null。 */
  statusCode: number | null;
  /** 底层网络错误码（Bun/Node 的 cause.code，如 ECONNREFUSED），取不到为 null。 */
  causeCode: string | null;
}

/**
 * 连接失败（无 HTTP 响应）的 message 特征。源头是 AI SDK provider-utils 的
 * handleFetchError：把 Bun/Node fetch 失败包装成 `Cannot connect to API: <原因>`。
 */
const NETWORK_MESSAGE_PATTERN =
  /cannot connect to api|fetch failed|failed to fetch|socket hang up|unable to connect/i;

/** 连接失败细分：DNS 解析失败 / 拒绝连接 / 超时 / 其他不可达。 */
function networkKind(causeCode: string | null, message: string | null): SessionErrorKind {
  const haystack = `${causeCode ?? ""} ${message ?? ""}`.toLowerCase();
  if (/enotfound|getaddrinfo/.test(haystack)) return "network-dns";
  if (/econnrefused|connectionrefused|failedtoopensocket/.test(haystack)) return "network-refused";
  if (/etimedout|timed out|timeout/.test(haystack)) return "network-timeout";
  return "network-unreachable";
}

/** 4.2.2 矩阵身份 → 分类 kind。未知身份返回 null，继续走既有分支。 */
function momaIdentityKind(id: string | null): SessionErrorKind | null {
  switch (id) {
    case "modelRequestInvalid": return "model-request-invalid";
    case "modelUnavailable": return "model-not-found";
    case "modelGrayUnreleased": return "model-gray-unreleased";
    case "modelPresetUnavailable": return "model-preset-unavailable";
    case "modelResourceMissing": return "model-resource-missing";
    case "contentRejected": return "content-rejected";
    case "accountBalanceInsufficient": return "balance-insufficient";
    case "apiKeyQuotaExceeded": return "api-key-quota";
    case "modelResponseTimeout": return "model-response-timeout";
    case "modelTpmLimited": return "tpm-limited";
    case "modelRpmLimited": return "rpm-limited";
    case "modelProviderUnavailable": return "provider-unavailable";
    case "modelApiStatusFailed": return "api-status-failed";
    default: return null;
  }
}

export function classifySessionError(error: unknown): SessionErrorClassification {
  const records = errorRecords(error);
  const name = error instanceof Error ? error.name : firstStringValue(records, ["name", "type"]);
  const message = getSessionErrorMessage(error);
  const statusCode = firstNumberValue(records, ["statusCode", "status"]);
  const causeCode = firstStringValue(records, ["code"]);
  const base = { statusCode, causeCode };
  const modelErrorId = mobileWorkModelErrorId(records);

  if (isAbortError(error)) return { ...base, kind: "aborted" };
  if (modelErrorId === "modelAutoRequestInvalid") return { ...base, kind: "model-auto-request-invalid" };
  if (modelErrorId === "modelAutoTargetMissing") return { ...base, kind: "model-auto-target-missing" };
  if (
    name === "ProviderModelNotFoundError"
    || modelErrorId === "modelUnavailable"
    || modelErrorId === "composerModelUnavailable"
  ) {
    return { ...base, kind: "model-not-found" };
  }
  // Moma 对照表第 9 行：404 一律是「模型资源不存在或已被删除」，状态码优先于原文措辞。
  // 引擎自身抛出的 ProviderModelNotFoundError 通常不带状态码，仍走上面的 model-not-found。
  if (statusCode === 404) return { ...base, kind: "model-resource-missing" };
  if (message !== null && MODEL_NOT_FOUND_MESSAGE_PATTERN.test(message)) {
    return { ...base, kind: "model-not-found" };
  }
  if (name === "ProviderAuthError") return { ...base, kind: classifyProviderAuthKind(message) };
  if (name === "MessageOutputLengthError") return { ...base, kind: "output-length" };
  if (name === "StructuredOutputError") return { ...base, kind: "structured-output" };
  if (name === "CompactionBlockedError") return { ...base, kind: "compaction-failed" };
  if (name === "ContextOverflowError" || (message !== null && CONTEXT_OVERFLOW_MESSAGE_PATTERN.test(message))) {
    return { ...base, kind: "context-overflow" };
  }
  if (statusCode === 400) {
    const kind = momaIdentityKind(classifyMomaError(400, message));
    if (kind) return { ...base, kind };
  }
  if (statusCode === 401) return { ...base, kind: classifyProviderAuthKind(message) };
  if (statusCode === 403) {
    const kind = momaIdentityKind(classifyMomaError(403, message));
    return { ...base, kind: kind ?? "provider-auth" };
  }
  if (statusCode === 422) return { ...base, kind: "model-response-timeout" };
  // 429：额度耗尽类（Remaining Quantity）与纯限流分流；TPM/RPM 细分优先于泛限流。
  if (statusCode === 429) {
    if (isUpstreamTokenQuotaExhaustedError(error) || (message !== null && isUpstreamTokenQuotaExhaustedMessage(message))) {
      return { ...base, kind: "provider-auth-quota" };
    }
    const kind = momaIdentityKind(classifyMomaError(429, message));
    return { ...base, kind: kind ?? "rate-limit" };
  }
  if (statusCode === 503) return { ...base, kind: "provider-unavailable" };
  if (statusCode === 504) return { ...base, kind: "model-response-timeout" };
  if (statusCode !== null && statusCode >= 500) return { ...base, kind: "api-status-failed" };
  // 连接失败没有 HTTP 响应（statusCode 为 null）；APICallError 也可能携带状态码,
  // 那是「服务返回了错误响应」而不是连不上,不往网络类归。
  if (statusCode === null && (name === "APICallError" || (message !== null && NETWORK_MESSAGE_PATTERN.test(message)))) {
    return { ...base, kind: networkKind(causeCode, message) };
  }
  return { ...base, kind: "unknown" };
}

/**
 * 把 opencode 错误摊平成 `withDiagnosticMetadata` 认识的形状。
 *
 * 两边的下钻规则不同：opencode 把 message/code 挂在 `data` / `cause` / `cause.data`
 * 上（errorRecords 就是为此存在），而 withDiagnosticMetadata 只读顶层字段——直接把
 * 原始 error 交过去，诊断字段一个也取不到。改 withDiagnosticMetadata 的下钻规则会
 * 波及设置面等共用调用方，故在会话侧先摊平。
 *
 * 刻意只带诊断三件套：合成对象不含 retryable / action，注册表登记的值才不会被覆盖。
 */
function sessionDiagnosticSource(error: unknown): Record<string, string> {
  const records = errorRecords(error);
  const message = getSessionErrorMessage(error);
  const traceId = firstStringValue(records, ["traceId"]);
  const causeCode = firstStringValue(records, ["causeCode", "code"]);
  return {
    ...(message ? { diagnosticMessage: message } : {}),
    ...(traceId ? { traceId } : {}),
    ...(causeCode ? { causeCode } : {}),
  };
}

/** kind → 注册表身份。abort 是用户动作/控制流，unknown 由调用面决定兜底，故为 null。 */
function sessionErrorPresentationId(kind: SessionErrorKind): MobileWorkErrorId | null {
  switch (kind) {
    case "model-auto-request-invalid": return "modelAutoRequestInvalid";
    case "model-auto-target-missing": return "modelAutoTargetMissing";
    case "model-not-found": return "modelUnavailable";
    case "model-gray-unreleased": return "modelGrayUnreleased";
    case "model-preset-unavailable": return "modelPresetUnavailable";
    case "model-resource-missing": return "modelResourceMissing";
    case "model-request-invalid": return "modelRequestInvalid";
    case "content-rejected": return "contentRejected";
    case "balance-insufficient": return "accountBalanceInsufficient";
    case "api-key-quota": return "apiKeyQuotaExceeded";
    case "provider-unavailable": return "modelProviderUnavailable";
    case "model-response-timeout": return "modelResponseTimeout";
    case "tpm-limited": return "modelTpmLimited";
    case "rpm-limited": return "modelRpmLimited";
    case "api-status-failed": return "modelApiStatusFailed";
    case "provider-auth-credential-invalid": return "providerAuthCredentialInvalid";
    case "provider-auth-credential-expired": return "providerAuthCredentialExpired";
    case "provider-auth-quota": return "providerAuthQuotaExhausted";
    case "provider-auth": return "providerAuth";
    case "rate-limit": return "rateLimit";
    case "context-overflow": return "contextOverflow";
    case "compaction-failed": return "compactionFailed";
    case "output-length": return "outputLength";
    case "structured-output": return "structuredOutput";
    case "network-dns": return "networkDns";
    case "network-refused": return "networkRefused";
    case "network-timeout": return "networkTimeout";
    case "network-unreachable": return "networkUnreachable";
    case "aborted":
    case "unknown":
      return null;
  }
}

/**
 * 把 OpenCode / Provider 的错误种类映射为 MobileWork 稳定错误对象。
 *
 * 展示身份（title/description/code）永远来自注册表——原始 provider 措辞不进用户文案。
 * 但**诊断字段必须带上**：此前这里返回的是裸 `resolveMobileWorkError(id)`，原始 error
 * 整个丢弃，于是「复制诊断信息」产出的报告除错误码和时间戳外全是 null，线上报错等于
 * 无从排查（2026-08-12 的 MW101050006 现场即如此）。`withDiagnosticMetadata` 内置脱敏，
 * 与设置面的 `resolveMobileWorkBoundaryError` 共用同一条管线。
 */
export function resolveSessionErrorPresentation(error: unknown): MobileWorkError | null {
  const classification = classifySessionError(error);
  const id = sessionErrorPresentationId(classification.kind);
  if (!id) return null;
  const base = classification.statusCode === null
    ? resolveMobileWorkError(id)
    : { ...resolveMobileWorkError(id), httpStatus: classification.statusCode };
  return withDiagnosticMetadata(base, sessionDiagnosticSource(error), "session");
}

/**
 * 未识别会话错误的兜底身份。与上面共用摊平逻辑：识别不出种类的错误恰恰最需要原始
 * 成因，否则「复制诊断信息」只能给出一个通用错误码。
 */
export function resolveSessionFallbackErrorPresentation(error: unknown): MobileWorkError {
  const { statusCode } = classifySessionError(error);
  const base = statusCode === null
    ? resolveMobileWorkError("sessionFailed")
    : { ...resolveMobileWorkError("sessionFailed"), httpStatus: statusCode };
  return withDiagnosticMetadata(base, sessionDiagnosticSource(error), "session");
}

/**
 * 重试耗尽时的身份还原：引擎的 retry 状态只带上游错误的 message，不带状态码
 * （`session.status` 的 `message` 字段）。客户端在第 5 次重试后主动终止，引擎
 * 回的是 MessageAbortedError，原始 429 已经不在事件流里；不还原的话用户只会看到
 * 通用的「连接重试失败」（MW103050002），TPM/RPM 限流卡永远出不来。
 *
 * 只还原能按原文唯一确定的 429 身份（SRS 4.2.2 第 11/12 行 TPM/RPM，以及直接
 * 429 路径已有的额度耗尽口径）：识别不出返回 null，由调用方维持既有呈现（死流
 * 归因或通用重试失败），不猜身份。
 *
 * 判定顺序必须与直接 429 分类（`classifySessionError`）一致：额度耗尽的原文常带
 * 「请求/配额被限制」，先判额度，否则会被 TPM/RPM 正则认成限流。
 */
export function resolveRetryStatusPresentation(message: string | null | undefined): MobileWorkError | null {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) return null;
  const id = isUpstreamTokenQuotaExhaustedMessage(text)
    ? "providerAuthQuotaExhausted"
    : rateLimitIdentityForMessage(text);
  if (!id) return null;
  return withDiagnosticMetadata(
    { ...resolveMobileWorkError(id), httpStatus: 429 },
    { diagnosticMessage: text },
    "session",
  );
}

/** 提交边界兼容 SDK 序列化的错误，保留错误身份及诊断字段。 */
export function resolveSessionSubmissionError(error: unknown): MobileWorkError {
  if (error instanceof MobileWorkPresentationError) return error.presentation;
  let source = error;
  const raw = getSessionErrorMessage(error);
  if (raw?.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") source = parsed;
    } catch {
      // 普通文本错误仍由统一分类器处理。
    }
  }
  if (firstNumberValue(errorRecords(source), ["status"]) !== null) {
    return resolveMobileWorkBoundaryError(source, "sessionFailed", "session");
  }
  return parseMobileWorkErrorMetadata(source)
    ?? resolveSessionErrorPresentation(source)
    ?? resolveSessionFallbackErrorPresentation(source);
}

/**
 * 会话错误的展示文案。kind → 本地化话术；识别不了的一律用通用兜底,原始细节留在
 * 控制台供排查。
 */
export function describeSessionError(error: unknown, fallback = t("app.error_session_failed")): string {
  const { kind } = classifySessionError(error);
  switch (kind) {
    case "aborted": return t("session.run_aborted");
    case "model-auto-request-invalid": return resolveMobileWorkError("modelAutoRequestInvalid").description;
    case "model-auto-target-missing": return resolveMobileWorkError("modelAutoTargetMissing").description;
    case "model-not-found": return resolveMobileWorkError("modelUnavailable").description;
    case "model-gray-unreleased": return resolveMobileWorkError("modelGrayUnreleased").description;
    case "model-preset-unavailable": return resolveMobileWorkError("modelPresetUnavailable").description;
    case "model-resource-missing": return resolveMobileWorkError("modelResourceMissing").description;
    case "model-request-invalid": return resolveMobileWorkError("modelRequestInvalid").description;
    case "content-rejected": return resolveMobileWorkError("contentRejected").description;
    case "balance-insufficient": return resolveMobileWorkError("accountBalanceInsufficient").description;
    case "api-key-quota": return resolveMobileWorkError("apiKeyQuotaExceeded").description;
    case "provider-unavailable": return resolveMobileWorkError("modelProviderUnavailable").description;
    case "model-response-timeout": return resolveMobileWorkError("modelResponseTimeout").description;
    case "tpm-limited": return resolveMobileWorkError("modelTpmLimited").description;
    case "rpm-limited": return resolveMobileWorkError("modelRpmLimited").description;
    case "api-status-failed": return resolveMobileWorkError("modelApiStatusFailed").description;
    case "provider-auth-credential-invalid": return resolveMobileWorkError("providerAuthCredentialInvalid").title;
    case "provider-auth-credential-expired": return resolveMobileWorkError("providerAuthCredentialExpired").title;
    case "provider-auth-quota": return resolveMobileWorkError("providerAuthQuotaExhausted").title;
    case "provider-auth": return resolveMobileWorkError("providerAuth").description;
    case "rate-limit": return t("app.error_rate_limit");
    case "context-overflow": return t("app.error_context_overflow");
    case "compaction-failed": return t("app.error_compaction_failed");
    case "output-length": return t("app.error_message_output_length");
    case "structured-output": return t("app.error_structured_output");
    case "network-dns": return t("app.error_network_dns");
    case "network-refused": return t("app.error_network_refused");
    case "network-timeout": return t("app.error_network_timeout");
    case "network-unreachable": return t("app.error_network_unreachable");
  }
  const message = getSessionErrorMessage(error);
  if (message) console.warn("[session-error] unrecognized session error:", safeStringify(error) ?? message);
  return fallback;
}
