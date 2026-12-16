import { expect, test } from "bun:test";
import { parseSearchToolOutput, parseWebSearchResults } from "./websearch-results";
import { isWebSearchToolPart } from "./build-in-tools";

const empty = { version: 1, provider: "360", query: "news", scope: "news", requestId: "609fba5b-342f-4cdb-ad31-42e945b55fca", requestStartedAt: "2026-09-11T03:05:37Z", retrievedAt: "2026-09-11T03:05:40Z", requestedTimeRange: null, candidateRequest: { mode: "none", count: 10 }, candidateCount: 0, matchedCount: 0, returnedCount: 0, excludedCounts: { invalid: 0, notPublication: 0, unknownTime: 0, outOfRange: 0, duplicate: 0, countLimit: 0, outputBudget: 0 }, coverage: "limited", warnings: ["没有候选"], results: [] };
test("360 JSON, historical Exa text and malformed responses remain distinct", () => {
  expect(parseSearchToolOutput(JSON.stringify(empty), "mobilework_search")).toMatchObject({ error: null, results: [], search: { candidateCount: 0 } });
  for (const value of ["{broken", "Title: legacy\nURL: https://example.com", JSON.stringify({ ...empty, returnedCount: 3 }), JSON.stringify({ ...empty, version: 2 })]) expect(parseSearchToolOutput(value, "mobilework_search").error).toBe("SEARCH_INVALID_RESPONSE");
  expect(parseWebSearchResults("Title: History\nURL: https://example.com/article\nHighlights: Original text")).toEqual([{ title: "History", url: "https://example.com/article", description: "Original text" }]);
  expect(isWebSearchToolPart({ type: "dynamic-tool", toolName: "mobilework_search", state: "input-available", toolCallId: "call", input: { query: "x" } })).toBe(true);
  expect(isWebSearchToolPart({ type: "dynamic-tool", toolName: "websearch", state: "input-available", toolCallId: "call", input: { query: "x" } })).toBe(true);
});

test("new five-source and historical ten-source JSON preserve saved order, dates and full UI snippets", () => {
  for (const count of [5, 10]) {
    const results = Array.from({ length: count }, (_, index) => ({
      id: `${empty.requestId}:${index + 1}`, title: `来源${index}`, url: `https://example.com/${index}`, siteName: "示例站点",
      snippet: `完整保存摘要 ${"中文😀".repeat(700)}`, publishedAt: "2026-10-30T03:00:00Z", timeEvidence: "provider_metadata", resultKind: "news", type: "engine", from: "news_onebox",
    }));
    const requestedTimeRange = { start: "2026-10-29T16:00:00Z", end: "2026-10-30T04:00:00Z" };
    const saved = { ...empty, results, returnedCount: count, matchedCount: count, candidateCount: count,
      requestedTimeRange, candidateRequest: { mode: "rolling_days", count: 20, freshDay: 2 } };
    const parsed = parseSearchToolOutput(JSON.stringify(saved), "mobilework_search");
    expect(parsed.error).toBeNull();
    expect(parsed.search?.requestedTimeRange).toEqual(requestedTimeRange);
    expect(parsed.results).toHaveLength(count);
    expect(parsed.results.map(item => item.url)).toEqual(results.map(item => item.url));
    expect(parsed.results[0]?.description).toBe(results[0].snippet);
    expect(parsed.results[0]?.publishedAt).toBe(results[0].publishedAt);
  }
});
