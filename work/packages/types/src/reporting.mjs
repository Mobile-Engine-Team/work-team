/**
 * 数据上报 V1.0 线上常量运行时实现（报文 wire shape 见 reporting.d.ts）。
 * 服务端插件与桌面主进程（MAF 拦截落盘信封）共用，禁止再写第二份。
 */

/** platformCode 固定值（数智员工所属平台系统名称）。 */
export const REPORT_PLATFORM_CODE = "mobilework";
/** appType 固定取值（§3.1 枚举 MobileWork；MobileCoder 形态不在本产品线上报）。 */
export const REPORT_APP_TYPE = "MobileWork";
/** 引擎侧拿不到的字段统一占位符（字符串字段用；数值字段用 0）。 */
export const REPORT_PLACEHOLDER = "N/A";
/** businessUnitCode 预占值（正式编码值待 CMCC，env MW_BUSINESS_UNIT_CODE 可覆盖）。 */
export const REPORT_DEFAULT_BUSINESS_UNIT_CODE = "CM052";
/** 会话标题未生成时的默认标题（不落裸会话 id）。 */
export const REPORT_DEFAULT_SESSION_TITLE = "新会话";

/* ------------------------------------------------------------------ *
 * 网关请求头（模型代理出站，网关联动上报口径）
 *
 * x-msg-id 由引擎插件按轮次注入：主会话取当前轮用户消息 id，子代理会话取
 * **发起委派的父轮用户消息 id**，网关据此把子代理 token 聚合到父轮。
 * x-req-prompt 只在每轮第一个网关 API 请求携带，内容是用户输入的提示词
 * （最多 100 字）；记忆整理会话不暴露整理用的对话转写，固定填
 * "MobileWork记忆整理"。
 * ------------------------------------------------------------------ */

/** x-req-prompt 头的字符上限（接口口径：最多 100 字，超出截断）。 */
export const GATEWAY_REQ_PROMPT_MAX_CHARS = 100;
/** 用户输入提示词请求头名。 */
export const GATEWAY_REQ_PROMPT_HEADER = "x-req-prompt";
/** 记忆整理会话的 x-req-prompt 固定值。 */
export const GATEWAY_MEMORY_CURATION_REQ_PROMPT = "MobileWork记忆整理";
/** 引擎插件写给本机模型代理的内部会话种类头（代理消费后不转发到网关）。 */
export const GATEWAY_INTERNAL_KIND_HEADER = "x-mw-context-internal";
/**
 * 引擎插件写给本机模型代理的「子代理所属父轮消息 id」头：取发起委派的
 * task part 所属用户消息（父会话排队新消息时不会串到新轮）；代理消费后
 * 不转发到网关。
 */
export const GATEWAY_PARENT_MSG_ID_HEADER = "x-mw-parent-msg-id";
/**
 * 引擎插件写给本机模型代理的「本会话当前轮消息 id」头：网关 x-msg-id 在子
 * 代理场景取父轮 id，但本机 trace registry / OTEL 关联仍按子会话自己的轮锚
 * 消费，代理用这个头保留原值（不转发到网关）。
 */
export const GATEWAY_OWN_MSG_ID_HEADER = "x-mw-own-msg-id";
/**
 * 记忆整理系统提示词的稳定前缀：渲染层构造提示词、引擎插件识别内部会话、
 * 桌面代理兜底识别共用一份，禁止各写一份字面量。
 */
export const MEMORY_CURATION_SYSTEM_PROMPT_PREFIX = "你是 MobileWork 的「对话记忆」整理器";

/**
 * 按「字」（Unicode 码点）截断 x-req-prompt：不劈开代理对，超长取前
 * {@link GATEWAY_REQ_PROMPT_MAX_CHARS} 个字符；首尾空白先清掉。
 */
export function truncateGatewayReqPrompt(text, maxChars = GATEWAY_REQ_PROMPT_MAX_CHARS) {
  const value = typeof text === "string" ? text.trim() : "";
  if (!value) return "";
  const limit =
    Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : GATEWAY_REQ_PROMPT_MAX_CHARS;
  let out = "";
  let count = 0;
  for (const ch of value) {
    if (count >= limit) break;
    out += ch;
    count += 1;
  }
  return out;
}

/** Map `process.platform` → CMCC `osSystem` 枚举（V1.0 字面值 macOS）。 */
export function reportOsSystemFromPlatform(platform) {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return String(platform);
  }
}

/** 引擎占位标题前缀（title agent 生成前引擎侧的「New session - {ISO}」指纹）。 */
const REPORT_GENERATED_TITLE_PREFIX = "New session - ";
/** 引擎 fork 副本在标题尾部追加/increment 的后缀。 */
const REPORT_FORK_TITLE_SUFFIX = / \(fork #\d+\)$/;
/** 占位标题期用首条用户消息做会话名的最大字符数。 */
export const REPORT_SESSION_PREVIEW_MAX_CHARS = 50;

/**
 * 判定引擎会话标题是否为占位名（「New session - {可解析时间戳}」，容忍 fork
 * 后缀）。与 UI `apps/app/src/app/lib/session-title.ts` 的 isGeneratedSessionTitle
 * 同规则——渲染层/服务端边界隔离不共享 import，改规则需双侧同步。
 */
export function isGeneratedReportSessionTitle(title) {
  const trimmed = title?.trim() ?? "";
  if (!trimmed.startsWith(REPORT_GENERATED_TITLE_PREFIX)) return false;
  const suffix = trimmed
    .slice(REPORT_GENERATED_TITLE_PREFIX.length)
    .replace(REPORT_FORK_TITLE_SUFFIX, "")
    .trim();
  return Boolean(suffix) && Number.isFinite(Date.parse(suffix));
}

/**
 * 首条用户消息 → 占位标题期的会话名预览：空白归一，超过
 * {@link REPORT_SESSION_PREVIEW_MAX_CHARS} 字符截断加 `...`。与 UI 同文件的
 * previewTitleFromUserMessage 同规则，需双侧同步。
 */
export function previewReportSessionTitle(text) {
  const normalized = text?.replace(/\s+/g, " ").trim() ?? "";
  if (!normalized) return "";
  const chars = Array.from(normalized);
  if (chars.length <= REPORT_SESSION_PREVIEW_MAX_CHARS) return normalized;
  return `${chars.slice(0, REPORT_SESSION_PREVIEW_MAX_CHARS).join("")}...`;
}

/* ------------------------------------------------------------------ *
 * token 五桶与轮终态（接口 §3.5 / §3.8）
 *
 * 服务端上报插件（按事件流组装 ModelCallDetail / ConversationDetail）与渲染层
 * （消息组尾部的消耗与状态行）同源 import 本段，两侧禁止再写第二份：界面上看到
 * 的消耗量与执行状态必须与平台收到的是同一笔账、同一个判决。
 * ------------------------------------------------------------------ */

/** 五桶全 0 判据：引擎静默失败（网关重试耗尽后消息直接置 completed、无 error/finish）。 */
function isZeroTokenBuckets(buckets) {
  return (buckets?.input ?? 0) === 0
    && (buckets?.output ?? 0) === 0
    && (buckets?.cacheRead ?? 0) === 0
    && (buckets?.cacheWrite ?? 0) === 0
    && (buckets?.reasoning ?? 0) === 0;
}

/**
 * 五桶求和 = 报文 `totalToken` 口径（接口 §3.5，含缓存读写的完整计费量）。
 *
 * 与引擎自身的 total 公式逐字一致（`input + output + reasoning +
 * cache.read + cache.write`）。模型代理捕获来源只有 input/output/cacheRead
 * 三桶可得、其余填 0，同一函数求和即得该降级口径。
 */
export function sumReportTokens(buckets) {
  return (buckets?.input ?? 0)
    + (buckets?.output ?? 0)
    + (buckets?.reasoning ?? 0)
    + (buckets?.cacheRead ?? 0)
    + (buckets?.cacheWrite ?? 0);
}

/**
 * 轮终态判决表（qaStatus）——上报与界面唯一事实源。
 *
 * - `MessageAbortedError`：按中止标记分档。有有效标记 = 用户主动停止 → stop；
 *   无标记 = 引擎内部中止 → timeout。
 * - 其它任何 errorName → fail。**此处刻意不枚举错误名**：引擎错误名会随版本增
 *   长（ProviderAuthError / ContextOverflowError / MessageOutputLengthError /
 *   StructuredOutputError / UnknownError …），按名单放行会把真实失败报成成功。
 * - 无 error 且无 finish 且五桶全 0 → timeout（引擎静默失败）。
 * - 其余 → success。
 *
 * 返回值不含 `intercept`：MAF 拦截是宿主侧事实（渲染层拦截组装 / 拦截轮落盘），
 * 由调用方在拿到本函数结果后覆盖。
 */
export function deriveReportQaStatus(input) {
  const errorName = input?.errorName;
  if (errorName === "MessageAbortedError") return input.userStopped ? "stop" : "timeout";
  if (errorName) return "fail";
  if (input?.finish === undefined && isZeroTokenBuckets(input?.tokens)) return "timeout";
  return "success";
}

/* ------------------------------------------------------------------ *
 * 用户停止的中止标记（唯一事实源：桌面主进程写、插件与渲染层同源读）
 *
 * 引擎消息上只有「这一轮被中止」这个事实（`MessageAbortedError`），**谁中止的**
 * 不在消息里——用户点停与引擎内部中止在帧上不可区分。区分它的事实由桌面主进程
 * 在用户点停止时落盘（`plugin-reporting/abort-marks/<sessionId>.json`），此前只有
 * 上报插件读它：界面只能靠运行态里的终止意图猜，而那份状态在轮结算时就复位了，
 * 于是「点了停止却显示执行超时」。故把读与判据提到这里——两侧同一份文件、同一个
 * 函数，界面状态与平台 qaStatus 同一事实、同一判据。
 * ------------------------------------------------------------------ */

/**
 * 中止标记有效期（自写入时刻起）。过期视为无标记 → 归 timeout：残留文件无害，
 * 也不会把很久以前的一次停止算到新的一轮头上。
 */
export const ABORT_MARK_TTL_MS = 10 * 60_000;

/**
 * 校验中止标记载荷：`reason === "stop"`、`at` 为正数、且未过期 → `{ at }`；
 * 缺失 / 损坏 / 过期 → null。
 *
 * `now` 由调用方给（插件在组轮时取一次、渲染层在读数时取一次），本函数不读时钟。
 */
export function parseAbortMark(payload, now) {
  const reason = typeof payload === "object" && payload !== null && "reason" in payload
    ? payload.reason
    : undefined;
  const at = typeof payload === "object" && payload !== null && "at" in payload
    ? payload.at
    : undefined;
  if (reason !== "stop" || !Number.isFinite(at) || at <= 0) return null;
  if (now - at > ABORT_MARK_TTL_MS) return null;
  return { at };
}

/* ------------------------------------------------------------------ *
 * 出站应答判定：成功 / 可重试 / 永久无效（唯一事实源）
 *
 * 平台把一部分失败放在业务码里（HTTP 仍是 200，实测 401「暂未登录或token
 * 已经过期」），只看 HTTP 状态会把这类事件当成功原地丢掉——既不进平台，
 * 也没有补投依据。故成功判据是「HTTP 2xx 且业务码 200」，失败按 HTTP 状态
 * 与业务码统一分档：可恢复的落 outbox 等清扫补投，永久无效的进 dead-letter。
 * 本函数是**上报出站（batchEventList）**判定的唯一事实源：插件直发与清扫共用，
 * 不得各判一次。桌面意见箱上传是另一套接口（成功体只有 feedbackId、无业务码），
 * 暂只判 HTTP，待其信封对齐后收敛到本函数。
 * ------------------------------------------------------------------ */

/** 平台成功业务码（HTTP 2xx 且业务码等于它才算入库）。 */
export const REPORT_SUCCESS_BUSINESS_CODE = 200;

/**
 * 业务码视角的可恢复码：401/403 是凭据这一会儿没读到（桌面正在换 token），
 * 408/425/429 是平台背压——都不是 schema 坏件，等恢复后补投即可。
 *
 * 与 HTTP 层刻意不同：HTTP 401/403（网关直接拒绝）仍判永久无效。现场该平台
 * 一律用「HTTP 200 + 业务码」表达凭据问题（用户日志包 106 次 POST 实测），故
 * 按此分档；「HTTP 401/403 是否也算可恢复」待拍板——若平台改用真 401 应答，
 * 事件会进 dead-letter 不补投。
 */
const RETRYABLE_BUSINESS_CODES = new Set([401, 403, 408, 425, 429]);

/** HTTP 状态视角的可恢复码：限流与请求超时类，重试即可恢复。 */
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429]);

/** 业务码取数字（字符串数字也认，平台换壳不改判据）；取不到 → null。 */
function toBusinessCode(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d{1,3}$/.test(value.trim())) return Number(value.trim());
  return null;
}

/** 从应答原文取平台业务码（顶层 `code`，兼容包在 `data.code`）；非 JSON / 无该字段 → null。 */
export function parseReportBusinessCode(body) {
  if (typeof body !== "string" || body.length === 0) return null;
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null) return null;
  return toBusinessCode(payload.code) ?? toBusinessCode(payload.data?.code) ?? null;
}

/**
 * 出站判定：HTTP 状态 + 应答原文 → `{ outcome, businessCode, reason }`。
 *
 * - HTTP 4xx（408/425/429 除外）→ `permanent`：报文被平台判非法，留证不补投；
 * - HTTP 408/425/429、5xx 及其余状态 → `retryable`；
 * - HTTP 2xx + 业务码 200 → `success`；
 * - HTTP 2xx + 业务码 401/403/408/425/429、5xx → `retryable`；
 * - HTTP 2xx + 其余 4xx 业务码 → `permanent`；
 * - HTTP 2xx + 取不到业务码（非 JSON、空体、网关兜底页）→ `retryable`：没有点名
 *   确认就不算入库，宁可靠 outbox 留着，`reason` 进 warn 供现场定位。
 *
 * `reason` 只用于日志，形如 `http 503`、`business 401`、`unparsed body`。
 */
export function classifyReportResponse(input) {
  const { status } = input;
  const businessCode = parseReportBusinessCode(input.body);
  if (status >= 200 && status < 300) {
    if (businessCode === REPORT_SUCCESS_BUSINESS_CODE) {
      return { outcome: "success", businessCode, reason: `business ${businessCode}` };
    }
    if (businessCode === null) {
      return { outcome: "retryable", businessCode: null, reason: "unparsed body" };
    }
    const retryable =
      RETRYABLE_BUSINESS_CODES.has(businessCode) || businessCode >= 500 || businessCode < 400;
    return {
      outcome: retryable ? "retryable" : "permanent",
      businessCode,
      reason: `business ${businessCode}`,
    };
  }
  const retryable = RETRYABLE_HTTP_STATUSES.has(status) || status >= 500 || status < 400;
  return { outcome: retryable ? "retryable" : "permanent", businessCode, reason: `http ${status}` };
}
