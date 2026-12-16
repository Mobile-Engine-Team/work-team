import { SEARCH_LIMITS, type SearchCandidate, type SearchPolicy, type SearchRequest } from "@openwork/types/search-contract";
import { SearchError } from "./search-errors.js";

const DAY_MS = 86_400_000;
// Seconds must fit a real four-digit-year timestamp; millisecond inputs are not guessed/repaired.
export function publicationSeconds(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 253402300799 ? seconds : null;
}

function providerDate(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(ms);
  const field = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${field("year")}-${field("month")}-${field("day")} ${field("hour")}:${field("minute")}:${field("second")}`;
}

export function searchCandidateRequest(input: SearchRequest, config: SearchPolicy, requestStartedAt: number): SearchCandidate {
  if (!input.timeRange) return { mode: "none", count: Math.max(SEARCH_LIMITS.minimumCandidates, input.count) };
  if (input.scope !== "news") throw new SearchError("SEARCH_TIME_SCOPE_UNSUPPORTED");
  const start = Date.parse(input.timeRange.start);
  const end = Date.parse(input.timeRange.end);
  const age = requestStartedAt - start;
  if (end > requestStartedAt) throw new SearchError("SEARCH_TIME_RANGE_IN_FUTURE");
  if (end - start > SEARCH_LIMITS.rangeDays * DAY_MS) throw new SearchError("SEARCH_TIME_RANGE_TOO_LONG");
  if (age > SEARCH_LIMITS.candidateDays * DAY_MS) throw new SearchError("SEARCH_TIME_RANGE_UNSUPPORTED");
  if (config.newsTimePolicy === "unverified") throw new SearchError("SEARCH_TIME_FILTER_UNVERIFIED");
  // V4.6 §4.3.3：上游可能按日历日或滚动日解释。放宽一天仅取候选，
  // 最多八天；不修改用户窗口，也不因七天查询的传输耗时误拒。
  if (config.newsTimePolicy === "rolling_days") return { mode: "rolling_days", count: SEARCH_LIMITS.count, freshDay: Math.min(SEARCH_LIMITS.candidateDays, Math.max(1, Math.ceil(age / DAY_MS)) + 1) };
  if (!config.providerTimeZone) throw new SearchError("SEARCH_CONFIG_INVALID");
  return { mode: "date_range", count: SEARCH_LIMITS.count, dateRange: `${providerDate(start, config.providerTimeZone)},${providerDate(end, config.providerTimeZone)}` };
}

export function publicationInRange(seconds: number, input: SearchRequest): boolean {
  return !input.timeRange || (seconds * 1000 >= Date.parse(input.timeRange.start) && seconds * 1000 <= Date.parse(input.timeRange.end));
}
