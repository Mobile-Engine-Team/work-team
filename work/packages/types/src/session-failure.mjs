/**
 * 会话异常三态与卡片目录（SRS v1.1 4.2 章的唯一事实源）。
 *
 * 只放「事实」：三态、动作集合、中止原因、续跑文案、上游错误矩阵。
 * 标题/说明文案、错误码注册留在应用层——这里不引用 i18n，也不认识 React。
 */

export const SESSION_FAILURE_ACTIONS = Object.freeze([
  "resend",
  "continue",
  "change-model",
  "network-check",
  "report",
  "feedback",
  "enable-full-access",
]);

/** 「继续执行」发送的续跑指令。与输出超长续写同款，不承诺工具幂等。 */
export const SESSION_CONTINUATION_TEXT =
  "上一轮执行被中断或已停止。请从已保留的进度继续完成原任务，不要重复已完成的内容和已成功的操作；需要重新执行工具时先确认当前状态。直接继续，不要开场白。";

/** T1 网络链接超时：从请求发出到首个响应/输出超过该时长即判超时（180 秒）。 */
export const MODEL_CONNECT_TIMEOUT_MS = 180_000;

/** T2 流式响应超时：流开始后连续无数据超过该时长即判超时（5 分钟）。 */
export const MODEL_STREAM_IDLE_TIMEOUT_MS = 5 * 60_000;

/** 权限卡无应答的判定时长（SRS 4.1 BR-06）：到点按拒绝处理并中止当前操作。 */
export const SESSION_PERMISSION_WAIT_TIMEOUT_MS = 10 * 60_000;

/**
 * 三态判定的优先级（BR-07「失败 > 超时 > 中止」）由 `resolveSessionFailure` 的
 * 「有展示身份先按身份定态，否则才看中止事实」体现；身份到状态的映射在下面的目录里。
 */
const FAILURE = Object.freeze({ state: "failure", actions: Object.freeze(["resend"]) });
const TIMEOUT = Object.freeze({ state: "timeout", actions: Object.freeze(["resend"]) });
/** 4.2.4 F2/F4–F11：重试 + 一键上报 + 提交反馈 + 切换模型。 */
const FAILURE_SWITCH_SUPPORT = Object.freeze({
  state: "failure",
  actions: Object.freeze(["resend", "report", "feedback", "change-model"]),
});
/** 4.2.4 F12–F14：重试 + 一键上报 + 提交反馈（不提供切换模型）。 */
const FAILURE_SUPPORT = Object.freeze({
  state: "failure",
  actions: Object.freeze(["resend", "report", "feedback"]),
});
/**
 * Moma 模型异常对照表（20261103）的操作列顺序：重试、提交反馈、一键上报、切换模型。
 * 与 4.2.4 的按钮集合相同，仅顺序不同；表格覆盖到的身份一律用这一组，
 * 保证按钮区从右到左与产品表格一致。
 */
const MOMA_FAILURE_SWITCH_SUPPORT = Object.freeze({
  state: "failure",
  actions: Object.freeze(["resend", "feedback", "report", "change-model"]),
});
/** Moma 表格里不提供「切换模型」的行：重试、提交反馈、一键上报。 */
const MOMA_FAILURE_SUPPORT = Object.freeze({
  state: "failure",
  actions: Object.freeze(["resend", "feedback", "report"]),
});
/** Moma 表格里不提供「重试」的行：提交反馈、一键上报、切换模型。 */
const MOMA_NO_RETRY_SWITCH_SUPPORT = Object.freeze({
  state: "failure",
  actions: Object.freeze(["feedback", "report", "change-model"]),
});
/** 4.2.5 T2：重试 + 一键上报 + 提交反馈。 */
const TIMEOUT_SUPPORT = Object.freeze({
  state: "timeout",
  actions: Object.freeze(["resend", "report", "feedback"]),
});
/** 4.2.5 T1：检测网络是主入口（4.2.7「异常提示弹窗右下角的检测网络按钮」）。 */
const TIMEOUT_NETWORK_SUPPORT = Object.freeze({
  state: "timeout",
  actions: Object.freeze(["network-check", "resend", "report", "feedback"]),
});

/**
 * 卡片身份目录：state / actions（顺序即按钮顺序；第一个不是上报/反馈的动作是主按钮，
 * 渲染在最右侧）。按钮集合逐张对齐 SRS v1.1 4.2.4 失败卡、4.2.5 超时表与 4.2.2 的操作列：
 * 高保真只画了 F8 一张卡、三个按钮（提交反馈 / 重试 / 切换模型）且没有一键上报，
 * 按「样式照高保、按钮照需规」以 SRS 与 BR-11 为准补齐。
 * 20261103 起，Moma 模型异常对照表覆盖到的身份以表格「操作」列为准；该表把
 * 「提交反馈」排在「一键上报」之前，故这些身份使用下方 MOMA_* 常量，与仍按
 * 4.2.4 顺序的失败卡并存（两组只差按钮顺序，集合相同，不是重复事实）。
 * 码、文案与 retryable 由应用层错误注册表（model-errors.mjs / mobilework-error.ts）
 * 提供，这里不复制；中止身份没有码。
 * 4.2 没有给按钮表的客户端内部身份（上下文溢出、输出超长等）沿用「主动作 + 上报/反馈」
 * 的既有出口，不静默拿掉用户唯一的求助入口。
 */
export const SESSION_FAILURE_CATALOG = Object.freeze({
  // ---- 4.2.4 失败卡（动作取自「可重试性与建议动作」列） ----
  providerAuthCredentialInvalid: Object.freeze({ state: "failure", actions: Object.freeze(["resend", "change-model"]) }),
  providerAuthCredentialExpired: FAILURE_SWITCH_SUPPORT,
  providerAuthQuotaExhausted: Object.freeze({ state: "failure", actions: Object.freeze(["resend"]) }),
  rateLimit: FAILURE_SWITCH_SUPPORT,
  networkDns: FAILURE_SWITCH_SUPPORT,
  networkRefused: FAILURE_SWITCH_SUPPORT,
  networkTimeout: FAILURE_SWITCH_SUPPORT,
  modelStreamIdleTimeout: FAILURE_SWITCH_SUPPORT,
  modelStreamEmpty: FAILURE_SWITCH_SUPPORT,
  networkUnreachable: FAILURE_SWITCH_SUPPORT,
  modelApiStatusFailed: FAILURE_SWITCH_SUPPORT,
  sessionFailed: FAILURE_SUPPORT,
  sessionRetryExhausted: FAILURE_SUPPORT,
  sessionStopFailed: FAILURE_SUPPORT,

  // ---- Moma 模型异常对照表 16 行（动作与顺序取自表格「操作」列） ----
  modelRequestInvalid: MOMA_FAILURE_SWITCH_SUPPORT,
  modelUnavailable: MOMA_NO_RETRY_SWITCH_SUPPORT,
  modelGrayUnreleased: MOMA_NO_RETRY_SWITCH_SUPPORT,
  modelPresetUnavailable: MOMA_NO_RETRY_SWITCH_SUPPORT,
  modelResourceMissing: MOMA_FAILURE_SWITCH_SUPPORT,
  contentRejected: Object.freeze({ state: "failure", actions: Object.freeze(["feedback", "report"]) }),
  accountBalanceInsufficient: MOMA_FAILURE_SUPPORT,
  apiKeyQuotaExceeded: MOMA_FAILURE_SUPPORT,
  modelResponseTimeout: MOMA_FAILURE_SWITCH_SUPPORT,
  modelTpmLimited: MOMA_FAILURE_SWITCH_SUPPORT,
  modelRpmLimited: MOMA_FAILURE_SWITCH_SUPPORT,
  modelProviderUnavailable: MOMA_FAILURE_SUPPORT,
  providerAuth: MOMA_NO_RETRY_SWITCH_SUPPORT,

  // ---- 4.2 未给按钮表的客户端内部身份：保留主动作 + 上报/反馈 ----
  composerModelUnavailable: Object.freeze({ state: "failure", actions: Object.freeze(["change-model", "report", "feedback"]) }),
  modelAutoRequestInvalid: FAILURE_SUPPORT,
  modelAutoTargetMissing: Object.freeze({ state: "failure", actions: Object.freeze(["change-model", "report", "feedback"]) }),
  contextOverflow: FAILURE_SUPPORT,
  outputLength: FAILURE_SUPPORT,
  structuredOutput: FAILURE_SUPPORT,

  // ---- 4.2.5 超时（客户端判定，无上游错误码） ----
  sessionNetworkTimeout: TIMEOUT_NETWORK_SUPPORT,
  sessionStreamIdleTimeout: TIMEOUT_SUPPORT,
  sessionRetryNetworkGate: TIMEOUT_NETWORK_SUPPORT,
  sessionRetryNetworkOfficeDown: TIMEOUT,
  sessionRetryNetworkInternetDown: TIMEOUT,
  sessionRetryNetworkBothDown: TIMEOUT,
  sessionRetryNetworkOk: TIMEOUT,

  // ---- 4.2.3 中止（无错误码） ----
  // 20261104 产品口径：用户主动取消不提供后续动作（用户已经明确结束本轮）；
  // 重复输出自动中止只保留「继续执行」。
  sessionUserStopped: Object.freeze({ state: "abort", actions: Object.freeze([]) }),
  sessionInterrupted: Object.freeze({ state: "abort", actions: Object.freeze(["continue"]) }),
  sessionRepeatedOutput: Object.freeze({ state: "abort", actions: Object.freeze(["continue"]) }),
  sessionPermissionTimeout: Object.freeze({ state: "abort", actions: Object.freeze(["continue", "enable-full-access"]) }),
});

/** 未知身份一律按失败 + 重新发送兜底，宁可多给一个出口。 */
export function sessionFailureDefinition(id) {
  return SESSION_FAILURE_CATALOG[id] ?? FAILURE;
}

export function sessionFailureState(id) {
  return sessionFailureDefinition(id).state;
}

export function sessionFailureIdentityForAbortReason(reason) {
  switch (reason) {
    case "repeated-output": return "sessionRepeatedOutput";
    case "permission-timeout": return "sessionPermissionTimeout";
    case "user-stop": return "sessionUserStopped";
    // 没有原因（快照/历史轮次/应用退出）时按 A4 呈现：说「不知道谁停的」
    // 比误报成「用户按了停止」更诚实。
    case "app-exit-or-engine-restart":
    case "policy-blocked":
    default:
      return "sessionInterrupted";
  }
}

/**
 * 429 限流的措辞细分：TPM / RPM。
 *
 * 引擎自动重试时只把上游错误的 message 放进 `session.status`（retry 状态），
 * 不带 HTTP 状态码；重试耗尽后客户端只能靠这行原文还原身份。措辞判据单独导出，
 * 供 `classifyMomaError(429)` 与会话侧重试路径共用，避免两份正则漂移。
 * 只认 TPM/RPM 两档：措辞是 429 专属，其他状态码不适用。
 */
export function rateLimitIdentityForMessage(message) {
  const text = typeof message === "string" ? message : "";
  if (/tpm|tokens? per minute|token.*限制/i.test(text)) return "modelTpmLimited";
  if (/rpm|requests? per minute|请求.*限制/i.test(text)) return "modelRpmLimited";
  return null;
}

/**
 * 4.2.2 的 Moma HTTP × message 矩阵。
 *
 * 状态码是主判据，原文关键词只用于同一状态码内的细分；匹配不到返回 null，
 * 由调用方落「模型接口请求失败」（F11）并保留状态码。原文可能随网关改版，
 * 因此这里的正则只认稳定语义，不认具体模型名。
 */
export function classifyMomaError(status, message) {
  const text = typeof message === "string" ? message : "";
  const has = (pattern) => pattern.test(text);

  if (status === 400) {
    if (has(/找不到模型|模型不存在|model[ _-]?not[ _-]?found|no such model|model does not exist/i)) return "modelUnavailable";
    if (has(/参数校验|参数错误|invalid[ _-]?(parameter|request)|validation/i)) return "modelRequestInvalid";
    return null;
  }
  if (status === 401) return "providerAuth";
  if (status === 403) {
    if (has(/内容不合规|content[ _-]?(policy|moderation)|审核未通过/i)) return "contentRejected";
    if (has(/余额不足|欠费|insufficient[ _-]?(balance|credit)|arrearage/i)) return "accountBalanceInsufficient";
    if (has(/api[ _-]?key.*(配额|上限)|配额上限|quota.*(exceed|limit)/i)) return "apiKeyQuotaExceeded";
    // 预设比灰度更具体（预设消息也可能带「暂无访问权限」），先判预设再判灰度。
    if (has(/预设.*(未上线|不是上线)|preset.*not.*(online|published)/i)) return "modelPresetUnavailable";
    if (has(/灰度|暂无访问权限/i)) return "modelGrayUnreleased";
    return "providerAuth";
  }
  // 对照表第 9 行：404 一律是「模型资源不存在或已被删除」，不再按原文细分。
  if (status === 404) return "modelResourceMissing";
  if (status === 422) return "modelResponseTimeout";
  if (status === 429) return rateLimitIdentityForMessage(text);
  if (status === 503) {
    if (has(/供应商|provider|routing|没有可用|服务不可用/i)) return "modelProviderUnavailable";
    return null;
  }
  if (status === 504) return "modelResponseTimeout";
  return null;
}

/** 一键上报包内异常现场片段（SRS v1.1 4.2.6 BR-11）的 schema 标识。 */
export const FEEDBACK_EXCEPTION_CONTEXT_SCHEMA = "mobilework-feedback-exception/v1";

/**
 * 由客户端自身判定或观测到的身份（其余按上游返回处理）。
 * 中止、客户端阈值超时、连接失败、代理死流与客户端流程终局都归 client。
 */
const CLIENT_ORIGIN_IDENTITIES = Object.freeze(new Set([
  "sessionUserStopped",
  "sessionInterrupted",
  "sessionRepeatedOutput",
  "sessionPermissionTimeout",
  "sessionNetworkTimeout",
  "sessionStreamIdleTimeout",
  "sessionRetryNetworkGate",
  "sessionRetryNetworkOfficeDown",
  "sessionRetryNetworkInternetDown",
  "sessionRetryNetworkBothDown",
  "sessionRetryNetworkOk",
  "modelStreamIdleTimeout",
  "modelStreamEmpty",
  "networkDns",
  "networkRefused",
  "networkTimeout",
  "networkUnreachable",
  "sessionRetryExhausted",
  "sessionStopFailed",
]));

export function sessionFailureOrigin(id) {
  return CLIENT_ORIGIN_IDENTITIES.has(id) ? "client" : "upstream";
}

const EXCEPTION_CONTEXT_STATES = new Set(["abort", "failure", "timeout"]);
const EXCEPTION_CONTEXT_IDENTITY = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const EXCEPTION_CONTEXT_CODE = /^[A-Z0-9_-]{1,32}$/;

/** 标识类字段只接受非空、无空白与控制字符的短字符串（不是路径，不做穿越处理）。 */
function safeIdentifier(value, maxLength) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;
  return trimmed;
}

/** 可选数值：缺省视为「没有」，给了但不合法则整段拒绝（BR-12 失败即终止上报）。 */
function optionalBoundedInteger(value, min, max) {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    return { ok: false, value: null };
  }
  return { ok: true, value };
}

/**
 * 校验并收敛异常现场片段：只保留白名单字段，多余字段一律丢弃。
 * 任何必填字段不合法返回 null，调用方据此终止上报（BR-12）。
 * origin 不取调用方输入，按身份重新推导，避免两处事实漂移。
 */
export function normalizeFeedbackExceptionContext(value) {
  if (!value || typeof value !== "object") return null;
  if (value.schema !== FEEDBACK_EXCEPTION_CONTEXT_SCHEMA) return null;
  const sessionId = safeIdentifier(value.sessionId, 200);
  const workspaceId = safeIdentifier(value.workspaceId, 200);
  const turnKey = safeIdentifier(value.turnKey, 200);
  const identity = typeof value.identity === "string" && EXCEPTION_CONTEXT_IDENTITY.test(value.identity)
    ? value.identity
    : null;
  const state = EXCEPTION_CONTEXT_STATES.has(value.state) ? value.state : null;
  const traceId = value.traceId === null || value.traceId === undefined
    ? null
    : safeIdentifier(value.traceId, 128);
  const code = value.code === null || value.code === undefined
    ? null
    : (typeof value.code === "string" && EXCEPTION_CONTEXT_CODE.test(value.code) ? value.code : null);
  const occurredAt = typeof value.occurredAt === "number"
    && Number.isInteger(value.occurredAt)
    && value.occurredAt > 0
    ? value.occurredAt
    : null;
  if (!sessionId || !workspaceId || !turnKey || !identity || !state || !occurredAt) return null;
  if (value.traceId !== null && value.traceId !== undefined && !traceId) return null;
  if (value.code !== null && value.code !== undefined && !code) return null;
  const httpStatus = optionalBoundedInteger(value.httpStatus, 100, 599);
  const retryAttempt = optionalBoundedInteger(value.retryAttempt, 0, 100);
  if (!httpStatus.ok || !retryAttempt.ok) return null;
  return Object.freeze({
    schema: FEEDBACK_EXCEPTION_CONTEXT_SCHEMA,
    sessionId,
    workspaceId,
    turnKey,
    state,
    identity,
    code,
    traceId,
    httpStatus: httpStatus.value,
    retryAttempt: retryAttempt.value,
    origin: sessionFailureOrigin(identity),
    occurredAt,
  });
}
