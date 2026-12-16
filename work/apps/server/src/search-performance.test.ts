import { expect, test } from "bun:test";
import { SEARCH_LIMITS, SEARCH_POLICY, searchRequestSchema, searchResultSchema, type SearchRequest } from "@openwork/types/search-contract";
import { normalizeSearchItems } from "./search-360-adapter.js";
import { createSearchService } from "./search-service.js";
import { searchCandidateRequest } from "./search-time-core.js";
import { shortenSearchSnippet } from "./search-result-budget.js";
import { searchModelView, projectSearchResults } from "./mobilecoder-plugins/search-model-view-core.js";
import OpenWorkCompactionPruner from "./mobilecoder-plugins/mobilework-compaction-pruner.js";
import type { WindowMessage } from "./mobilecoder-plugins/compaction-pruner-core.js";
import { createSearchPlugin } from "./mobilecoder-plugins/search-tool-core.js";

const NOW = Date.parse("2026-10-30T12:00:00+08:00");
const identity = { requestId: "609fba5b-342f-4cdb-ad31-42e945b55fca", requestStartedAt: new Date(NOW).toISOString(), retrievedAt: new Date(NOW + 12).toISOString(), candidateRequest: { mode: "none" as const, count: 10 } };
const items = (count: number) => Array.from({ length: count }, (_, index) => ({
  url: `https://example.com/政策/${index}?a=1&b=2`, title: `政策来源 ${index}`, site_name: "示例发布机构", time: NOW / 1000 - index,
  type: "engine", from: "news_onebox", summary_ai: `适用对象${index}：企业。实施日期：2026年10月30日。例外条件：仅供示例。${"中文😀摘要。".repeat(300)}`,
}));
const context = { sessionID: "fixture", callID: "call", directory: "D:/fixture" };
const fetcher = (handle: (url: URL) => Response): typeof fetch => Object.assign(async (url: string | URL | Request) => handle(new URL(url instanceof Request ? url.url : url)), { preconnect: fetch.preconnect });

test("new default selects five from ten candidates; explicit counts preserve rank and never refill", async () => {
  for (const count of [undefined, 1, 5, 12, 20]) {
    let calls = 0;
    const input = searchRequestSchema.parse({ query: "政策", scope: "news", ...(count === undefined ? {} : { count }) });
    const service = createSearchService({ resolveApiKey: () => "fixture-key", now: () => NOW, fetcher: fetcher(url => {
      calls++;
      expect(url.searchParams.get("count")).toBe(String(Math.max(10, count ?? 5)));
      expect(url.searchParams.get("summary_len")).toBe("500");
      expect(url.searchParams.has("fresh_day")).toBe(false);
      return Response.json({ errno: 0, items: items(10) });
    }) });
    const result = await service.search({ input, context }, new AbortController().signal);
    expect(result.returnedCount).toBe(Math.min(count ?? 5, 10));
    expect(result.results.map(item => item.title)).toEqual(items(result.returnedCount).map(item => item.title));
    expect(result.excludedCounts.countLimit).toBe(10 - result.returnedCount);
    expect(calls).toBe(1);
  }
});

test("seven rolling days stay strict after delay; eight-day historical boundary is explicit", async () => {
  const range = { start: new Date(NOW - 7 * 86400000).toISOString(), end: new Date(NOW).toISOString() };
  const input: SearchRequest = { query: "新闻", scope: "news", count: 5, timeRange: range };
  for (const delay of [0, 1, 5000, 60_000]) {
    expect(searchCandidateRequest(input, SEARCH_POLICY, NOW + delay)).toEqual({ mode: "rolling_days", count: 20, freshDay: 8 });
  }
  const edge = { ...input, timeRange: { start: new Date(NOW - 8 * 86400000).toISOString(), end: new Date(NOW - 7 * 86400000).toISOString() } };
  expect(searchCandidateRequest(edge, SEARCH_POLICY, NOW)).toMatchObject({ freshDay: 8 });
  expect(() => searchCandidateRequest(edge, SEARCH_POLICY, NOW + 1)).toThrow("暂不支持");
  const candidate = searchCandidateRequest(input, SEARCH_POLICY, NOW + 12);
  const boundary = [
    { ...items(1)[0], url: "https://example.com/start", time: Date.parse(range.start) / 1000 },
    { ...items(1)[0], url: "https://example.com/too-early", time: Date.parse(range.start) / 1000 - 1 },
    ...items(1),
    { ...items(1)[0], url: "https://example.com/future", time: NOW / 1000 + 1 },
    { ...items(1)[0], url: "https://example.com/unknown", time: undefined },
    { ...items(1)[0], url: "https://example.com/realtime", from: "box_enhance", page_time: "2026-10-30 12:00:00" },
  ];
  const result = normalizeSearchItems(boundary, input, { ...identity, candidateRequest: candidate });
  expect(result.requestedTimeRange).toEqual(range);
  expect(result.returnedCount).toBe(2);
  expect(result.excludedCounts).toMatchObject({ outOfRange: 2, unknownTime: 1, notPublication: 1 });
  expect(result.warnings.join()).toContain("八天上限");
  expect(result.coverage).toBe("limited");
});

test("date_range deployments never also send fresh_day", async () => {
  let calls = 0;
  const service = createSearchService({ policy: { ...SEARCH_POLICY, newsTimePolicy: "date_range", providerTimeZone: "Asia/Shanghai" }, resolveApiKey: () => "fixture-key", now: () => NOW, fetcher: fetcher(url => {
    calls++;
    expect(url.searchParams.has("date_range")).toBe(true);
    expect(url.searchParams.has("fresh_day")).toBe(false);
    return Response.json({ errno: 0, items: [] });
  }) });
  await service.search({ input: { query: "新闻", scope: "news", timeRange: { start: new Date(NOW - 1000).toISOString(), end: new Date(NOW).toISOString() } }, context }, new AbortController().signal);
  expect(calls).toBe(1);
});

test("persisted JSON shrinks summaries before sources; extreme metadata keeps a hard 32KiB limit", () => {
  const result = normalizeSearchItems(items(20), { query: "政策", scope: "news", count: 20 }, identity);
  expect(result.returnedCount).toBe(20);
  expect(result.excludedCounts.outputBudget).toBe(0);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(SEARCH_LIMITS.outputBytes);
  const extreme = items(20).map(item => ({ ...item, url: `${item.url}&long=${"x".repeat(9000)}` }));
  const limited = normalizeSearchItems(extreme, { query: "政策", scope: "news", count: 20 }, identity);
  expect(limited.excludedCounts.outputBudget).toBeGreaterThan(0);
  expect(limited.warnings.join()).toContain("仅展示部分来源");
  expect(Buffer.byteLength(JSON.stringify(limited))).toBeLessThanOrEqual(SEARCH_LIMITS.outputBytes);
  expect(searchResultSchema.safeParse(limited).success).toBe(true);
  for (const item of limited.results) expect(extreme.some(original => original.url === item.url)).toBe(true);
});

test("Unicode sentence shortening keeps complete characters and compact view keeps all evidence fields", () => {
  expect(shortenSearchSnippet("😀".repeat(501), 500)).toBe(`${"😀".repeat(499)}…`);
  const sentence = `${"甲".repeat(310)}。${"乙".repeat(300)}`;
  expect(shortenSearchSnippet(sentence, 500)).toBe(`${"甲".repeat(310)}。…`);
  for (const count of [5, 20]) {
    const result = normalizeSearchItems(items(count), { query: "政策", scope: "news", count }, identity);
    const view = searchModelView(result);
    expect(Buffer.byteLength(view)).toBeLessThanOrEqual(SEARCH_LIMITS.modelOutputBytes);
    for (const item of result.results) {
      for (const field of [item.id, item.title, item.url, item.siteName, item.publishedAt!, item.timeEvidence]) expect(view).toContain(field);
    }
    expect(view).toContain("coverage=limited");
    expect(view).toContain("适用对象0：企业。实施日期：2026年10月30日。例外条件：仅供示例。");
    expect(view).not.toContain("result_read");
  }
});

test("metadata over model target remains complete with a warning instead of UI/source divergence", () => {
  const result = normalizeSearchItems(items(5).map(item => ({ ...item, url: `${item.url}&long=${"x".repeat(2300)}` })), { query: "政策", scope: "news", count: 5 }, identity);
  const view = searchModelView(result);
  for (const item of result.results) expect(view).toContain(item.url);
  expect(view).toContain("来源信息本身超过约10KiB");
});

test("shared hook projects recent, aged and summary search copies before generic pruning; saved state stays intact", async () => {
  const result = normalizeSearchItems(items(5), { query: "政策", scope: "news", count: 5 }, identity);
  const original: WindowMessage = { info: { role: "assistant", id: "m", sessionID: "s" }, parts: [
    { type: "tool", tool: "mobilework_search", callID: "search", state: { status: "completed", output: JSON.stringify(result), input: { query: "政策" } } },
    { type: "tool", tool: "bash", callID: "bash", state: { status: "completed", output: "x".repeat(15000) } },
  ] };
  const saved = structuredClone(original), plugin = await OpenWorkCompactionPruner();
  for (const hook of [plugin["experimental.chat.messages.transform"], plugin["experimental.compaction.messages.transform"]]) for (const length of [1, 24]) {
    const view: WindowMessage[] = [original, ...Array.from({ length: length - 1 }, () => ({ info: { role: "user" } }))];
    await hook({}, { messages: view });
    expect(view[0].parts?.[0].state?.output).toBe(searchModelView(result));
    expect(view[0].parts?.map(part => part.callID)).toEqual(["search", "bash"]);
    expect(view[0].info).toBe(original.info);
    if (length === 24) expect(view[0].parts?.[1].state?.output).toContain("工具结果中段已省略");
    const once = structuredClone(view);
    await hook({}, { messages: view });
    expect(view).toEqual(once);
  }
  expect(original).toEqual(saved);
  expect(searchResultSchema.safeParse(JSON.parse(original.parts![0].state!.output!)).success).toBe(true);
  const errors: WindowMessage[] = [{ info: { role: "assistant" }, parts: [{ type: "tool", tool: "mobilework_search", state: { status: "error", output: JSON.stringify(result) } }] }];
  const before = structuredClone(errors);
  expect(projectSearchResults(errors).size).toBe(0);
  expect(errors).toEqual(before);
  const cleared: WindowMessage[] = [{ info: { role: "assistant" }, parts: [{ type: "tool", tool: "mobilework_search", state: { status: "completed", output: "[Old tool result content cleared]", time: { compacted: NOW } } }] }];
  const clearedBefore = structuredClone(cleared);
  await plugin["experimental.compaction.messages.transform"]({}, { messages: cleared });
  expect(cleared).toEqual(clearedBefore);
});

test("diagnostics separate credential, upstream, processing and transcript time without logging search content", async () => {
  let instant = NOW;
  const serverDiagnostics: Record<string, unknown>[] = [], pluginDiagnostics: Record<string, unknown>[] = [], engineLogs: unknown[] = [];
  const service = createSearchService({ now: () => instant, diagnostic: value => serverDiagnostics.push(value),
    resolveApiKey: () => { instant += 7; return "fixture-private-key"; }, fetcher: fetcher(() => {
      instant += 19;
      return Response.json({ errno: 0, items: items(1) });
    }) });
  const query = "不能进入诊断的查询正文";
  const plugin = await createSearchPlugin({ now: () => NOW, env: { MOBILEWORK_SERVER_URL: "http://127.0.0.1:1234", MOBILEWORK_SERVER_TOKEN: "private-local-token" },
    diagnostic: value => pluginDiagnostics.push(value),
    fetcher: Object.assign(async (_url: string | URL | Request, init?: RequestInit) => Response.json(await service.search(JSON.parse(String(init?.body)), init?.signal ?? new AbortController().signal)), { preconnect: fetch.preconnect }),
  })({ client: { session: { messages: async () => ({ data: [
    { info: { id: "u", sessionID: "fixture", role: "user", time: { created: NOW - 100 } }, parts: [{ type: "text", text: query }] },
    { info: { id: "m", sessionID: "fixture", role: "assistant", parentID: "u", time: { created: NOW } }, parts: [{ type: "tool", tool: "mobilework_search", callID: "call", state: { status: "running", input: { query }, time: { start: NOW } } }] },
  ] }) }, app: { log: async params => { engineLogs.push(params); } } } });
  await plugin.tool.mobilework_search.execute({ query }, { ...context, messageID: "m", abort: new AbortController().signal });
  expect(serverDiagnostics[0]).toMatchObject({ credentialWaitMs: 7, upstreamMs: 19, processingMs: 0, durationMs: 26, outcome: "success" });
  expect(pluginDiagnostics[0]).toMatchObject({ outcome: "success", returnedCount: 1 });
  for (const phase of ["sessionReadMs", "prepareMs", "serviceMs", "durationMs"]) expect(pluginDiagnostics[0][phase]).toBeGreaterThanOrEqual(0);
  expect(engineLogs[0]).toMatchObject({ service: "mobilework-search", level: "debug", message: "search_completed" });
  const logs = JSON.stringify([serverDiagnostics, pluginDiagnostics, engineLogs]);
  for (const privateValue of [query, "fixture-private-key", "private-local-token", "http://127.0.0.1:1234", "政策来源"]) expect(logs).not.toContain(privateValue);
});
