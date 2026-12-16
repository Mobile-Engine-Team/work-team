import { z } from "zod";

export const SEARCH_TOOL_NAME = "mobilework_search";
export const SEARCH_NATIVE_DENY_RULE = Object.freeze({ permission: "websearch", pattern: "*", action: "deny" });
export const SEARCH_LIMITS = Object.freeze({ queryCharacters: 256, count: 20, defaultCount: 5, minimumCandidates: 10, snippetCharacters: 1500, modelSnippetCharacters: 500, modelOutputBytes: 10 * 1024, responseBytes: 2 * 1024 * 1024, outputBytes: 32 * 1024, timeoutMs: 20_000, rangeDays: 7, candidateDays: 8 });
export const SEARCH_API_KEY_ENV = "MOBILEWORK_SEARCH_API_KEY";
export const searchApiKeySchema = z.string().min(1).max(64 * 1024).refine((value) => value === value.trim() && !/[\r\n\0]/.test(value));
const absoluteTime = z.iso.datetime({ offset: true });
export const searchTimeRangeSchema = z.object({ start: absoluteTime, end: absoluteTime }).strict()
  .refine(({ start, end }) => Date.parse(start) <= Date.parse(end));
const searchRequestArgs = {
  query: z.string().trim().min(1).refine((value) => [...value].length <= SEARCH_LIMITS.queryCharacters, "搜索词最多 256 个字符"),
  scope: z.enum(["web", "news"]).default("web"),
  count: z.number().int().min(1).max(SEARCH_LIMITS.count).default(SEARCH_LIMITS.defaultCount),
  timeRange: searchTimeRangeSchema.optional().describe("仅用于新闻的明确发布时间区间；start/end 必须带 Z 或 +08:00 等时区。公司背景、行情交易日、财报期间不使用此字段。"),
};
export const searchRequestSchema = z.object(searchRequestArgs).strict();
export const searchToolArgs = {
  ...searchRequestArgs,
  freshness: z.enum(["today", "yesterday", "1d", "2d", "3d", "4d", "5d", "6d", "7d"]).optional().describe("仅筛选新闻发布时间：today 为当地今天截至检索时刻，yesterday 为当地昨天，1d–7d 为过去 N×24 小时。内部取时；与 timeRange 二选一。"),
  timeZone: z.string().trim().min(1).max(80).optional().describe("freshness 的时区，默认主机时区；可指定 Asia/Shanghai、UTC 或 +08:00。"),
};
export const searchToolRequestSchema = z.object(searchToolArgs).strict()
  .refine(value => !(value.freshness && value.timeRange), "freshness 与 timeRange 不能同时使用")
  .refine(value => !value.timeZone || !!value.freshness, "timeZone 仅与 freshness 一起使用");
export const searchContextSchema = z.object({ sessionID: z.string().min(1).max(256), callID: z.string().min(1).max(256), directory: z.string().min(1).max(4096) }).strict();
export const searchEnvelopeSchema = z.object({ input: searchRequestSchema, context: searchContextSchema }).strict();
const count = z.number().int().nonnegative();
export const searchExcludedSchema = z.object({ invalid: count, notPublication: count, unknownTime: count, outOfRange: count, duplicate: count, countLimit: count, outputBudget: count }).strict();
export const searchCandidateSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none"), count: count }).strict(),
  z.object({ mode: z.literal("rolling_days"), count: count, freshDay: z.number().int().min(1).max(8) }).strict(),
  z.object({ mode: z.literal("date_range"), count: count, dateRange: z.string().min(1) }).strict(),
]);
const httpUrl = z.string().url().refine((value) => /^https?:\/\//i.test(value));
export const searchResultSchema = z.object({
  version: z.literal(1), provider: z.literal("360"), query: z.string(), scope: z.enum(["web", "news"]),
  requestId: z.string().uuid(), requestStartedAt: absoluteTime, retrievedAt: absoluteTime,
  requestedTimeRange: searchTimeRangeSchema.nullable(), candidateRequest: searchCandidateSchema,
  candidateCount: count, matchedCount: count, returnedCount: count, excludedCounts: searchExcludedSchema,
  coverage: z.literal("limited"), warnings: z.array(z.string()),
  results: z.array(z.object({
    id: z.string(), title: z.string(), url: httpUrl, siteName: z.string(), snippet: z.string(),
    publishedAt: absoluteTime.nullable(), timeEvidence: z.enum(["provider_metadata", "unknown", "not_publication"]),
    resultKind: z.enum(["web", "news", "knowledge", "realtime"]), type: z.string(), from: z.string(),
  }).strict()).max(SEARCH_LIMITS.count),
}).strict().refine((value) => value.returnedCount === value.results.length
  && value.matchedCount >= value.returnedCount
  && value.candidateCount === value.returnedCount + Object.values(value.excludedCounts).reduce((sum, n) => sum + n, 0));

// These semantic causes use the existing HTTP error registry; no new MW numbers.
export const SEARCH_ERRORS = Object.freeze({
  SEARCH_NOT_CONFIGURED: [503, "搜索服务尚未配置。"],
  SEARCH_CONFIG_INVALID: [503, "搜索服务配置无效，请联系管理员。"],
  SEARCH_DISABLED: [503, "搜索服务尚未启用。"],
  SEARCH_TIME_FILTER_UNVERIFIED: [422, "新闻时间筛选尚未完成验证，暂时无法按指定日期检索。"],
  SEARCH_TIME_SCOPE_UNSUPPORTED: [422, "网页搜索不支持按发布时间筛选；明确需要发布时间筛选时请使用 scope=news。"],
  SEARCH_TIME_RANGE_UNSUPPORTED: [422, "暂不支持该历史发布时间区间；当前新闻日期检索只支持起点在最近八天内的范围。"],
  SEARCH_TIME_RANGE_TOO_LONG: [422, "新闻发布时间区间最多七天；不能擅自缩短用户明确要求的范围。"],
  SEARCH_TIME_RANGE_IN_FUTURE: [422, "新闻发布时间区间的截止晚于当前检索时刻；请检查日期，查询今天时优先使用 freshness=today。"],
  SEARCH_TIME_ZONE_INVALID: [422, "无法解析查询时区；请使用 Asia/Shanghai、UTC 或 +08:00 等有效时区。"],
  SEARCH_TIME_REQUIRED: [422, "相对日期搜索需要先单独调用 local_time，取得结果后再调用搜索。不能并行取时和搜索。"],
  SEARCH_QUERY_STOPPED: [422, "这条日期查询已停止，不能去掉日期重试；请说明限制。其他独立查询可继续，重试本查询需用户新要求。"],
  SEARCH_TURN_BUSY: [409, "相同日期查询正在执行，请等待已有结果。"],
  SEARCH_CONTEXT_UNAVAILABLE: [503, "无法读取本轮搜索所需的会话上下文，未发起检索。"],
  SEARCH_RESPONSE_TOO_LARGE: [502, "搜索响应超过大小限制。"],
  SEARCH_INVALID_REQUEST: [400, "搜索参数无效。"],
  SEARCH_AUTH_FAILED: [502, "搜索服务凭据异常，请联系管理员。"],
  SEARCH_QUOTA_EXCEEDED: [429, "搜索服务余额或日额度不足。"],
  SEARCH_ACCESS_DENIED: [403, "搜索套餐未授权或访问受限。"],
  SEARCH_ENTITLEMENT_EXPIRED: [403, "搜索服务使用期限已到期。"],
  SEARCH_RATE_LIMITED: [429, "搜索服务请求频率受限，请稍后再试。"],
  SEARCH_TIMEOUT: [504, "搜索请求超时。"],
  SEARCH_UPSTREAM_FAILED: [502, "搜索服务暂时不可用。"],
  SEARCH_UPSTREAM_LIMITED: [502, "搜索供应商内部资源受限。"],
  SEARCH_BLOCKED: [403, "搜索请求被供应商风险控制拒绝。"],
  SEARCH_INVALID_RESPONSE: [502, "搜索服务返回了无效响应。"],
  SEARCH_CANCELLED: [499, "搜索已取消。"],
});

// 所有环境共用搜索协议参数；凭据由登录身份从云端获取，不读取本地搜索配置。
export const SEARCH_POLICY = Object.freeze({
  enabled: true, webRefProm: "aiso-sr", newsRefProm: "aiso-news", newsTimePolicy: "rolling_days",
});
export const searchPolicySchema = z.object({
  enabled: z.boolean(),
  webRefProm: z.literal("aiso-sr"), newsRefProm: z.enum(["aiso-news", "360so-v-news"]),
  newsTimePolicy: z.enum(["unverified", "rolling_days", "date_range"]),
  providerTimeZone: z.string().optional(),
}).strict().refine((value) => {
  if (value.newsTimePolicy !== "date_range") return true;
  if (!value.providerTimeZone) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value.providerTimeZone }).format(); return true; } catch { return false; }
});

export function stripSearchPrivateEnv(env) {
  for (const name of Object.keys(env)) {
    if (/^MOBILEWORK_SEARCH_(?:API_KEY|CONFIG_PATH|CONFIG_B64|ENVIRONMENT)$/i.test(name)
      || /^(?:MW_SEARCH_|VITE_.*SEARCH_)/i.test(name)
      || /^(?:MOBILE_CODER_ENABLE_EXA|OPENCODE_ENABLE_PARALLEL)$/i.test(name)) delete env[name];
  }
  return env;
}
