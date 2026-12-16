import { SEARCH_LIMITS, type SearchCandidate, type SearchItem, type SearchPolicy, type SearchRequest, type SearchResult } from "@openwork/types/search-contract";
import { SearchError, upstreamSearchError } from "./search-errors.js";
import { publicationInRange, publicationSeconds } from "./search-time-core.js";
import { fitSearchResultBudget } from "./search-result-budget.js";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function rawText(value: unknown): string { return typeof value === "string" ? value : ""; }
export function searchPlainText(value: unknown, limit: number): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", hellip: "…", mdash: "—", ndash: "–" };
  const text = rawText(value).replace(/<[^>]*>/g, "").replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (!code.startsWith("#")) return entities[code.toLowerCase()] ?? whole;
    const number = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : "";
  }).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  return [...text].slice(0, limit).join("");
}

function cleanSearchTrailingPromotion(text: string): string {
  // 只删除已复现的完整尾部推广组合，避免误伤正文中的品牌或功能介绍。
  const promotion = /(?:夸克)?AI写作精准出击\s*[-–—:：]?\s*输入主题\s*[,，]\s*一键生成/i.exec(text);
  if (!promotion || promotion.index === 0 || text.length - promotion.index > 160) return text;
  const suffix = text.slice(promotion.index);
  if (!/按需增删改写/.test(suffix) && !/节省.{0,30}时间精力/.test(suffix)) return text;
  return text.slice(0, promotion.index).trimEnd();
}

async function readResponse(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new SearchError("SEARCH_INVALID_RESPONSE");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > SEARCH_LIMITS.responseBytes) {
        await reader.cancel();
        throw new SearchError("SEARCH_RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw new SearchError("SEARCH_INVALID_RESPONSE"); }
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
}

export function normalizeSearchItems(items: unknown[], input: SearchRequest, identity: Pick<SearchResult, "requestId" | "requestStartedAt" | "retrievedAt" | "candidateRequest">): SearchResult {
  const result: SearchResult = {
    version: 1, provider: "360", query: input.query, scope: input.scope, ...identity,
    requestedTimeRange: input.timeRange ?? null, candidateCount: items.length, matchedCount: 0, returnedCount: 0,
    excludedCounts: { invalid: 0, notPublication: 0, unknownTime: 0, outOfRange: 0, duplicate: 0, countLimit: 0, outputBudget: 0 },
    coverage: "limited", warnings: ["本次检索仅覆盖有限候选，不保证完整召回。"], results: [],
  };
  // Observe conflicts before filtering, so an out-of-range duplicate cannot hide disagreement.
  const observedTimes = new Map<string, number | null>();
  let timeConflict = false;
  for (const item of items) {
    if (!record(item) || typeof item.url !== "string") { result.excludedCounts.invalid++; continue; }
    let url: URL;
    try { url = new URL(item.url); } catch { result.excludedCounts.invalid++; continue; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) { result.excludedCounts.invalid++; continue; }
    const type = rawText(item.type);
    const from = rawText(item.from);
    const resultKind: SearchItem["resultKind"] = type === "biu_graph" || from === "box_enhance" ? "realtime"
      : from === "km2" ? "knowledge" : type === "news" || from === "news_onebox" || input.scope === "news" ? "news" : "web";
    const seconds = publicationSeconds(item.time);
    const duplicate = observedTimes.has(url.href);
    if (observedTimes.has(url.href) && observedTimes.get(url.href) !== seconds) timeConflict = true;
    else observedTimes.set(url.href, seconds);
    if (input.timeRange && resultKind === "realtime") { result.excludedCounts.notPublication++; continue; }
    if (input.timeRange && seconds === null) { result.excludedCounts.unknownTime++; continue; }
    if (seconds !== null && !publicationInRange(seconds, input)) { result.excludedCounts.outOfRange++; continue; }
    if (duplicate) { result.excludedCounts.duplicate++; continue; }
    result.matchedCount++;
    if (result.results.length >= input.count) { result.excludedCounts.countLimit++; continue; }
    result.results.push({
      id: `${identity.requestId}:${result.results.length + 1}`, url: item.url,
      title: searchPlainText(item.title, 300) || url.hostname,
      siteName: searchPlainText(item.site_name ?? item.siteName ?? item.site, 200) || url.hostname,
      snippet: cleanSearchTrailingPromotion(searchPlainText(rawText(item.summary_ai).trim() ? item.summary_ai : item.summary, SEARCH_LIMITS.snippetCharacters)),
      publishedAt: resultKind !== "realtime" && seconds !== null ? new Date(seconds * 1000).toISOString() : null,
      timeEvidence: resultKind === "realtime" ? "not_publication" : seconds === null ? "unknown" : "provider_metadata",
      resultKind, type: searchPlainText(type, 128), from: searchPlainText(from, 128),
    });
  }
  if (input.timeRange) result.warnings.push("按检索结果标注的发布时间筛选，尚未独立核验原网页发布时间。");
  if (identity.candidateRequest.mode === "rolling_days") {
    result.warnings.push("供应商日历日与滚动日可能不同，已放宽候选天数；最终仍按请求的发布时间窗口筛选。");
    if (identity.candidateRequest.freshDay === SEARCH_LIMITS.candidateDays) result.warnings.push("候选已达八天上限，可能遗漏窗口内来源；不代表完整覆盖。请求窗口未缩短。");
  }
  if (timeConflict) result.warnings.push("同一来源存在相互冲突的时间标注，需读取原网页核验。");
  if (!items.length) result.warnings.push("本次检索没有返回候选结果，不代表网上不存在相关内容。");
  else if (!result.matchedCount) result.warnings.push("本次检索未获得可确认符合条件的结果。");
  else if (result.matchedCount < input.count) result.warnings.push("符合条件的候选少于请求数量，未追加查询。");
  if (result.excludedCounts.countLimit) result.warnings.push("按请求数量仅展示部分结果。");
  result.returnedCount = result.results.length;
  return fitSearchResultBudget(result);
}

export async function search360(input: SearchRequest, config: SearchPolicy & { apiKey: string }, candidate: SearchCandidate, requestId: string, requestStartedAt: number, signal: AbortSignal, fetcher: typeof fetch = fetch, now: () => number = Date.now): Promise<{ result: SearchResult; diagnostics: Record<string, unknown> }> {
  const refProm = input.scope === "news" ? config.newsRefProm : config.webRefProm;
  const vertical = refProm === "360so-v-news";
  const url = new URL(vertical ? "https://api.360.cn/saas/vertical" : "https://api.360.cn/v2/mwebsearch");
  url.search = new URLSearchParams({ q: input.query, ref_prom: refProm, sid: requestId, count: String(candidate.count), summary_len: String(SEARCH_LIMITS.modelSnippetCharacters) }).toString();
  if (candidate.mode === "rolling_days") url.searchParams.set("fresh_day", String(candidate.freshDay));
  if (candidate.mode === "date_range") url.searchParams.set("date_range", candidate.dateRange);
  signal.throwIfAborted();
  const upstreamStarted = now();
  const response = await fetcher(url, { method: vertical ? "POST" : "GET", headers: { Authorization: config.apiKey }, signal, redirect: "error" });
  let payload: unknown;
  try { payload = await readResponse(response, signal); }
  catch (error) {
    if (!response.ok && error instanceof SearchError && error.code === "SEARCH_INVALID_RESPONSE") throw upstreamSearchError(response.status, undefined, { requestId });
    throw error;
  }
  const errno = record(payload) && typeof payload.errno === "number" && Number.isInteger(payload.errno) ? payload.errno : undefined;
  const retryAfter = response.headers.get("retry-after");
  const retryAfterSeconds = retryAfter && /^\d{1,8}$/.test(retryAfter) ? Number(retryAfter) : undefined;
  if (!response.ok || (errno !== undefined && errno !== 0)) throw upstreamSearchError(response.status, errno, { requestId, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) });
  if (!record(payload) || errno !== 0 || !Array.isArray(payload.items)) throw new SearchError("SEARCH_INVALID_RESPONSE", { requestId, httpStatus: response.status });
  signal.throwIfAborted();
  const processingStarted = now();
  const result = normalizeSearchItems(payload.items, input, { requestId, requestStartedAt: new Date(requestStartedAt).toISOString(), retrievedAt: new Date(processingStarted).toISOString(), candidateRequest: candidate });
  return {
    result,
    diagnostics: { httpStatus: response.status, errno, upstreamMs: processingStarted - upstreamStarted, processingMs: now() - processingStarted, ...(typeof payload.count === "number" ? { providerCount: payload.count } : {}) },
  };
}
