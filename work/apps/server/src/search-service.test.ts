import { describe, expect, test } from "bun:test";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { SEARCH_API_KEY_ENV, SEARCH_LIMITS, SEARCH_POLICY, searchRequestSchema, searchResultSchema, stripSearchPrivateEnv, type SearchPolicy, type SearchRequest } from "@openwork/types/search-contract";
import { normalizeSearchItems } from "./search-360-adapter.js";
import { createSearchService } from "./search-service.js";
import { publicationSeconds, searchCandidateRequest } from "./search-time-core.js";
import { formatError } from "./errors.js";
import { SearchError } from "./search-errors.js";
import { createSearchPlugin } from "./mobilecoder-plugins/search-tool-core.js";
import MobileworkBuiltinToolPolicy from "./mobilecoder-plugins/mobilework-builtin-tool-policy.js";
import dateEvidence from "./fixtures/search-date-evidence.json" with { type: "json" };

const NOW = Date.parse("2026-09-11T11:05:37+08:00");
const KEY = "fixture-private-search-credential";
const profile: SearchPolicy = { ...SEARCH_POLICY, newsTimePolicy: "rolling_days" };
const context = { sessionID: "fixture-session", callID: "fixture-call", directory: "D:/fixture" };
const input: SearchRequest = { query: "中文 C++ 新闻", scope: "news", count: 10, timeRange: { start: "2026-09-11T00:00:00+08:00", end: "2026-09-11T11:05:37+08:00" } };
const item = (n = 1, time: unknown = NOW / 1000) => ({ title: "<em>新闻</em> &amp; &#x4E2D;", url: `https://example.com/${n}?signed=a%2Bb`, time, type: "engine", from: "news_onebox", summary_ai: "<b>摘要</b>", contentdtl: "private full text" });
const identity = { requestId: "609fba5b-342f-4cdb-ad31-42e945b55fca", requestStartedAt: new Date(NOW).toISOString(), retrievedAt: new Date(NOW).toISOString(), candidateRequest: { mode: "none" as const, count: 10 } };
const makeFetch = (handler: (url: URL, init: RequestInit) => Response | Promise<Response>): typeof fetch => Object.assign(async (url: string | URL | Request, init?: RequestInit) => handler(new URL(url instanceof Request ? url.url : url), init ?? {}), { preconnect: fetch.preconnect });
const search = (fetcher: typeof fetch, policy = profile) => createSearchService({ policy, resolveApiKey: () => KEY, fetcher, now: () => NOW });
const signal = () => new AbortController().signal;

describe("search contract and date policy", () => {
  test("saved September 11 date metadata: 4→4, 4→3, 5→1 and the empty narrow window", () => {
    for (const evidence of dateEvidence) {
      const result = normalizeSearchItems(evidence.items, { ...input, timeRange: evidence.timeRange }, { ...identity, requestId: evidence.requestId });
      expect(result.returnedCount).toBe(evidence.expected);
      expect(result.coverage).toBe("limited");
      expect(searchResultSchema.safeParse(result).success).toBe(true);
    }
  });
  test("strict request fields, Unicode limit, offset, integer count and range order", () => {
    expect(searchRequestSchema.parse({ query: " 文本 " })).toEqual({ query: "文本", scope: "web", count: 5 });
    for (const raw of [{ query: "😀".repeat(257) }, { query: "x", count: 1.5 }, { query: "x", apiKey: KEY }, { ...input, timeRange: { start: "2026-09-11T00:00:00", end: input.timeRange!.end } }, { ...input, timeRange: { start: input.timeRange!.end, end: input.timeRange!.start } }]) expect(searchRequestSchema.safeParse(raw).success).toBe(false);
    expect(searchRequestSchema.safeParse({ query: "😀".repeat(256) }).success).toBe(true);
  });
  test("seconds reject booleans, zero, exponent, fractional text, overflow and milliseconds", () => {
    for (const value of [true, false, null, undefined, "", " ", 0, -1, "1.1", "1e9", "-1", NOW, String(NOW), Number.MAX_SAFE_INTEGER, 1.5]) expect(publicationSeconds(value)).toBeNull();
    expect(publicationSeconds(String(NOW / 1000))).toBe(NOW / 1000);
  });
  test("fixed cutoff, delayed seven-day request, midnight, host UTC and DST", () => {
    expect(searchCandidateRequest(input, profile, NOW)).toEqual({ mode: "rolling_days", count: 20, freshDay: 2 });
    const sevenDays = { ...input, timeRange: { start: new Date(NOW - 7 * 86400000).toISOString(), end: new Date(NOW).toISOString() } };
    expect(searchCandidateRequest(sevenDays, profile, NOW + 5000)).toMatchObject({ freshDay: 8 });
    expect(sevenDays.timeRange.end).toBe(new Date(NOW).toISOString());
    expect(searchCandidateRequest(input, profile, Date.parse("2026-09-12T00:00:01+08:00"))).toMatchObject({ freshDay: 3 });
    for (const [start, end, days] of [["2026-03-08T00:00:00-05:00", "2026-03-09T00:00:00-04:00", 1], ["2026-11-01T00:00:00-04:00", "2026-11-02T00:00:00-05:00", 2]] as const) {
      expect(searchCandidateRequest({ ...input, timeRange: { start, end } }, profile, Date.parse(end))).toMatchObject({ freshDay: days + 1 });
    }
    expect(() => searchCandidateRequest(input, { ...profile, newsTimePolicy: "unverified" }, NOW)).toThrow("尚未完成验证");
    expect(() => searchCandidateRequest({ ...input, scope: "web" }, profile, NOW)).toThrow("网页搜索不支持");
    expect(() => searchCandidateRequest(input, profile, NOW - 1)).toThrow("截止晚于当前检索时刻");
    expect(() => searchCandidateRequest({ ...input, timeRange: { start: new Date(NOW - 8 * 86400000).toISOString(), end: new Date(NOW).toISOString() } }, profile, NOW)).toThrow("最多七天");
    expect(() => searchCandidateRequest(input, profile, NOW + 9 * 86400000)).toThrow("暂不支持");
    expect(searchCandidateRequest(input, { ...profile, newsTimePolicy: "date_range", providerTimeZone: "Asia/Shanghai" }, NOW)).toEqual({ mode: "date_range", count: 20, dateRange: "2026-09-11 00:00:00,2026-09-11 11:05:37" });
  });
  test("closed endpoints, types, unknown time, duplicate conflict and mutually exclusive counts", () => {
    const start = Date.parse(input.timeRange!.start) / 1000;
    const result = normalizeSearchItems([item(1, start), item(2, NOW / 1000), item(3, start - 1), item(4, NOW / 1000 + 1), item(5, ""), { ...item(6), type: "biu_graph" }, { ...item(7), url: "javascript:alert(1)" }, item(1, start + 1)], input, identity);
    expect(result.results).toHaveLength(2);
    expect(result.results[0]?.title).toBe("新闻 & 中");
    expect(result.excludedCounts).toEqual({ invalid: 1, notPublication: 1, unknownTime: 1, outOfRange: 2, duplicate: 1, countLimit: 0, outputBudget: 0 });
    expect(result.warnings.join()).toContain("冲突");
    expect(JSON.stringify(result)).not.toContain("contentdtl");
    expect(searchResultSchema.safeParse(result).success).toBe(true);
    const mixed = normalizeSearchItems([{ ...item(), type: "biu_graph", from: "box_enhance" }, { ...item(2), type: "金融,制造", from: "km2" }], { query: "x", scope: "web", count: 10 }, identity);
    expect(mixed.results[0]).toMatchObject({ resultKind: "realtime", publishedAt: null, timeEvidence: "not_publication" });
    expect(mixed.results[1]?.resultKind).toBe("knowledge");
  });
  test("removes only the reproduced trailing Quark promotion from search snippets", () => {
    const prefix = "哪个朝代以北京为都城?以北京为首都:燕、辽、金、元、明、清、中华民国、中华人民共和国春秋:战国时期为燕国国都,当时称为蓟。辽代:为陪都,称燕京。金朝:自1153年完颜亮迁都燕京(今北京)起至121";
    const promotion = "夸克AI写作精准出击-输入主题,一键生成,还能按需增删改写,为你节省大量时间精力";
    const promoted = normalizeSearchItems([{ ...item(), title: "哪个朝代以北京为都城?", url: "https://zhidao.baidu.com/question/144756717886387765.html", summary_ai: `${prefix} ${promotion}` }], { query: "北京都城", scope: "web", count: 10 }, identity);
    expect(promoted.results[0]).toMatchObject({ title: "哪个朝代以北京为都城?", url: "https://zhidao.baidu.com/question/144756717886387765.html", snippet: prefix });
    const unchanged = [
      promotion,
      `${prefix} 夸克AI写作精准出击-输入主题,一键生成。`,
      "本文分析AI写作精准出击这一宣传语，介绍输入主题、一键生成与按需增删改写能力。",
      "普通网页摘要，不包含任何推广内容。",
    ];
    for (const snippet of unchanged) {
      const result = normalizeSearchItems([{ ...item(), summary_ai: snippet }], { query: "x", scope: "web", count: 10 }, identity);
      expect(result.results[0]?.snippet).toBe(snippet);
    }
  });
  test("separate snippet, total JSON and final count budgets keep full links", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ ...item(i), summary_ai: "😀中".repeat(10000), contentdtl: "中".repeat(65000) }));
    const output = normalizeSearchItems(items, { query: "x", count: 20, scope: "web" }, identity);
    expect(Buffer.byteLength(JSON.stringify(output))).toBeLessThanOrEqual(SEARCH_LIMITS.outputBytes);
    expect(output.excludedCounts.outputBudget).toBe(0);
    expect(output.returnedCount).toBe(20);
    expect(output.results[0]?.url).toBe(items[0]?.url);
    expect([...(output.results[0]?.snippet ?? "")].length).toBeLessThan(1500);
    expect(output.warnings.join()).toContain("摘要已缩短");
    expect(searchResultSchema.safeParse(output).success).toBe(true);
  });
});

describe("upstream protocol, failures and request lifecycle", () => {
  test("cloud credentials enable web and news without local JSON; ambient static keys are ignored", async () => {
    const legacyNames = [SEARCH_API_KEY_ENV, "MOBILEWORK_SEARCH_CONFIG_PATH", "MOBILEWORK_SEARCH_ENVIRONMENT"];
    const previous = legacyNames.map(name => process.env[name]);
    const seen: string[] = [];
    let credentialCalls = 0;
    const fetcher = makeFetch((url, init) => {
      expect(new Headers(init.headers).get("authorization")).toBe(KEY);
      seen.push(url.searchParams.get("ref_prom") ?? "");
      return Response.json({ errno: 0, items: [item()] });
    });
    try {
      process.env[SEARCH_API_KEY_ENV] = "retired-static-key";
      process.env.MOBILEWORK_SEARCH_CONFIG_PATH = "missing-or-obsolete-search-config.json";
      process.env.MOBILEWORK_SEARCH_ENVIRONMENT = "dev";
      const service = createSearchService({ resolveApiKey: () => { credentialCalls++; return KEY; }, fetcher, now: () => NOW });
      for (const scope of ["web", "news"] as const) {
        const result = await service.search({ input: { query: "资料", scope, count: 1 }, context }, signal());
        expect(result.returnedCount).toBe(1);
      }
      expect(credentialCalls).toBe(2);
      expect(seen).toEqual(["aiso-sr", "aiso-news"]);
      await expect(createSearchService({ fetcher }).search({ input: { query: "资料" }, context }, signal()))
        .rejects.toMatchObject({ code: "SEARCH_NOT_CONFIGURED" });
      expect(seen).toHaveLength(2);
      expect((await service.search({ input, context }, signal())).returnedCount).toBe(1);
      expect(credentialCalls).toBe(3);
    } finally {
      legacyNames.forEach((name, i) => {
        if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i];
      });
    }
  });
  test("one request, raw Authorization, URL encoding, fresh_day only, new sid per call", async () => {
    const ids: string[] = [];
    const service = search(makeFetch((url, init) => {
      expect(url.origin).toBe("https://api.360.cn"); expect(url.pathname).toBe("/v2/mwebsearch");
      expect(new Headers(init.headers).get("authorization")).toBe(KEY); expect(init.method).toBe("GET"); expect(init.redirect).toBe("error");
      expect(url.searchParams.get("q")).toBe(input.query); expect(url.searchParams.get("count")).toBe("20"); expect(url.searchParams.get("fresh_day")).toBe("2"); expect(url.searchParams.has("date_range")).toBe(false);
      expect(url.searchParams.get("summary_len")).toBe("500");
      ids.push(url.searchParams.get("sid")!); return Response.json({ errno: 0, items: [item()] });
    }));
    for (let i = 0; i < 2; i++) expect((await service.search({ input, context }, signal())).returnedCount).toBe(1);
    expect(new Set(ids).size).toBe(2);
  });
  test("vertical deployment uses POST query and empty body, never fallback", async () => {
    const service = search(makeFetch((url, init) => {
      expect(url.pathname).toBe("/saas/vertical"); expect(init.method).toBe("POST"); expect(init.body).toBeUndefined();
      expect(url.searchParams.get("ref_prom")).toBe("360so-v-news");
      return Response.json({ errno: 0, items: [item(1, String(NOW / 1000))] });
    }), { ...profile, newsRefProm: "360so-v-news" });
    expect((await service.search({ input, context }, signal())).returnedCount).toBe(1);
  });
  test("business error overrides HTTP 200/401; no raw provider errors or keys", async () => {
    for (const [errno, code] of [[1002, "SEARCH_AUTH_FAILED"], [20202, "SEARCH_ACCESS_DENIED"], [20206, "SEARCH_ENTITLEMENT_EXPIRED"], [1004, "SEARCH_QUOTA_EXCEEDED"], [1005, "SEARCH_RATE_LIMITED"], [10201, "SEARCH_TIMEOUT"], [20208, "SEARCH_UPSTREAM_LIMITED"], [10301, "SEARCH_BLOCKED"]] as const) {
      let calls = 0;
      try { await search(makeFetch(() => { calls++; return Response.json({ errno, message: KEY }); })).search({ input, context }, signal()); throw new Error("Expected failure"); }
      catch (error) { expect(error).toBeInstanceOf(SearchError); if (!(error instanceof SearchError)) throw error; const body = formatError(error); expect(body.causeCode).toBe(code); expect(body.retryable).toBe(false); expect(JSON.stringify(body)).not.toContain(KEY); }
      expect(calls).toBe(1);
    }
  });
  test("missing credentials, invalid/disabled/unverified policy and malformed requests never call upstream", async () => {
    const fetcher = makeFetch(() => { throw new Error("Must not fetch"); });
    const service = createSearchService({ policy: profile, fetcher, now: () => NOW });
    await expect(service.search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_NOT_CONFIGURED" });
    await expect(search(fetcher, { ...profile, newsTimePolicy: "unverified" }).search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_TIME_FILTER_UNVERIFIED" });
    await expect(search(fetcher, { ...profile, enabled: false }).search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_DISABLED" });
    await expect(search(fetcher, { ...profile, newsTimePolicy: "date_range" }).search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_CONFIG_INVALID" });
    await expect(search(fetcher).search({ input: { ...input, sid: "fake" }, context }, signal())).rejects.toMatchObject({ code: "SEARCH_INVALID_REQUEST" });
  });
  test("invalid JSON/schema differ from successful zero results and response overflow", async () => {
    for (const response of [new Response("bad"), Response.json({ items: [] }), Response.json({ errno: 0 }), Response.json({ errno: "0", items: [] })]) await expect(search(makeFetch(() => response)).search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_INVALID_RESPONSE" });
    const empty = await search(makeFetch(() => Response.json({ errno: 0, items: [] }))).search({ input, context }, signal());
    expect(empty.candidateCount).toBe(0); expect(empty.warnings.join()).toContain("候选");
    await expect(search(makeFetch(() => new Response("x".repeat(SEARCH_LIMITS.responseBytes + 1)))).search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_RESPONSE_TOO_LARGE" });
  });
  test("all searches reach upstream without client queueing; cancellation and failures stay isolated", async () => {
    for (const sessionCount of [1, 6]) {
      let release: () => void = () => {};
      const gate = new Promise<void>(resolve => { release = resolve; });
      let upstreamCalls = 0;
      const requestIds = new Set<string | null>();
      let cancelledUpstream = 0;
      const service = search(makeFetch((url, init) => new Promise<Response>((resolve, reject) => {
        upstreamCalls++;
        requestIds.add(url.searchParams.get("sid"));
        const abort = () => { cancelledUpstream++; reject(init.signal?.reason); };
        init.signal?.addEventListener("abort", abort, { once: true });
        void gate.then(() => {
          init.signal?.removeEventListener("abort", abort);
          resolve(Response.json({ errno: url.searchParams.get("q") === "rate-limited" ? 1005 : 0, items: [] }));
        });
      })));
      const controller = new AbortController();
      const tasks = Array.from({ length: 24 }, (_, i) => service.search({
        input: { ...input, query: i === 1 ? "rate-limited" : `独立新闻 ${i}` },
        context: { ...context, sessionID: `session-${i % sessionCount}`, callID: `call-${i}` },
      }, i === 0 ? controller.signal : signal()));
      const settled = Promise.allSettled(tasks);
      // Credential resolution only schedules microtasks. Hold every upstream
      // response until the next event-loop turn to observe actual concurrency.
      await new Promise<void>(resolve => setImmediate(resolve));
      const startedBeforeAnyCompleted = upstreamCalls;
      controller.abort();
      release();
      const outcomes = await settled;
      expect(startedBeforeAnyCompleted).toBe(24);
      expect(requestIds.size).toBe(24);
      expect(cancelledUpstream).toBe(1);
      expect(outcomes[0]).toMatchObject({ status: "rejected", reason: { code: "SEARCH_CANCELLED" } });
      expect(outcomes[1]).toMatchObject({ status: "rejected", reason: { code: "SEARCH_RATE_LIMITED" } });
      for (const outcome of outcomes.slice(2)) expect(outcome).toMatchObject({ status: "fulfilled", value: { returnedCount: 0 } });
    }
  });
  test("total timeout and active cancellation abort upstream; diagnostics contain no secrets", async () => {
    let aborted = false; const diagnostics: unknown[] = [];
    const service = createSearchService({ policy: profile, resolveApiKey: () => KEY, now: () => NOW, timeoutMs: 10, diagnostic: value => diagnostics.push(value), fetcher: makeFetch((_url, init) => new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => { aborted = true; reject(new Error(KEY)); }, { once: true }))) });
    await expect(service.search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_TIMEOUT" }); expect(aborted).toBe(true); expect(diagnostics).toHaveLength(1); expect(JSON.stringify(diagnostics)).not.toContain(KEY);
  });
  test("private variables cannot enter child environments", () => {
    expect(stripSearchPrivateEnv({ MOBILEWORK_SEARCH_TICKET: "authorized-connector-ticket" })).toEqual({ MOBILEWORK_SEARCH_TICKET: "authorized-connector-ticket" });
    expect(stripSearchPrivateEnv({ MOBILEWORK_SEARCH_API_KEY: KEY, mobilework_search_config_path: "private", MW_SEARCH_KEY: KEY, VITE_SEARCH_KEY: KEY, MOBILE_CODER_ENABLE_EXA: "1", OPENCODE_ENABLE_PARALLEL: "1", PATH: "kept" })).toEqual({ PATH: "kept" });
  });
  test("each search resolves the current cloud credential, supports rotation and fails closed after clearing", async () => {
    const previous = process.env[SEARCH_API_KEY_ENV];
    const seen: Array<string | null> = [];
    const service = createSearchService({ policy: profile, now: () => NOW, resolveApiKey: () => process.env[SEARCH_API_KEY_ENV],
      fetcher: makeFetch((_url, init) => { seen.push(new Headers(init.headers).get("authorization")); return Response.json({ errno: 0, items: [] }); }),
    });
    try {
      delete process.env[SEARCH_API_KEY_ENV];
      await expect(service.search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_NOT_CONFIGURED" });
      process.env[SEARCH_API_KEY_ENV] = "cloud-key-one";
      await service.search({ input, context }, signal());
      process.env[SEARCH_API_KEY_ENV] = "cloud-key-two";
      await service.search({ input, context }, signal());
      process.env[SEARCH_API_KEY_ENV] = "bad\nheader";
      await expect(service.search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_CONFIG_INVALID" });
      delete process.env[SEARCH_API_KEY_ENV];
      await expect(service.search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_NOT_CONFIGURED" });
      expect(seen).toEqual(["cloud-key-one", "cloud-key-two"]);
      const oldConfig = { ...profile, apiKey: KEY };
      await expect(search(makeFetch(() => { throw new Error("must not fetch"); }), oldConfig).search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_CONFIG_INVALID" });
    } finally {
      if (previous === undefined) delete process.env[SEARCH_API_KEY_ENV]; else process.env[SEARCH_API_KEY_ENV] = previous;
    }
  });
  test("timeout and caller cancellation finish while shared credential prefetch is pending", async () => {
    const service = createSearchService({ policy: profile, now: () => NOW, timeoutMs: 20,
      resolveApiKey: () => new Promise<string>(() => {}), fetcher: makeFetch(() => { throw new Error("must not fetch"); }),
    });
    const controller = new AbortController();
    const cancelled = service.search({ input, context }, controller.signal);
    await Promise.resolve(); controller.abort();
    await expect(cancelled).rejects.toMatchObject({ code: "SEARCH_CANCELLED" });
    await expect(service.search({ input, context }, signal())).rejects.toMatchObject({ code: "SEARCH_TIMEOUT" });
  });
  test("plugin maps trusted context and cancellation, throws real tool errors", async () => {
    const controller = new AbortController();
    const plugin = await createSearchPlugin({ env: { MOBILEWORK_SERVER_URL: "http://127.0.0.1:1234", MOBILEWORK_SERVER_TOKEN: "local-token" }, fetcher: makeFetch(async (url, init) => {
      expect(url.pathname).toBe("/search"); expect(new Headers(init.headers).get("authorization")).toBe("Bearer local-token"); expect(init.signal?.aborted).toBe(false);
      expect(JSON.parse(String(init.body)).context).toEqual(context);
      return Response.json(formatError(new SearchError("SEARCH_ACCESS_DENIED")), { status: 403 });
    }) })({ client: { session: { messages: async (params, options) => {
      expect(params).toEqual({ sessionID: context.sessionID, directory: context.directory });
      expect(options.signal).toBeInstanceOf(AbortSignal);
      return { data: [
        { info: { id: "user", sessionID: context.sessionID, role: "user", time: { created: NOW } }, parts: [{ type: "text", text: "搜索资料" }] },
        { info: { id: "assistant", sessionID: context.sessionID, role: "assistant", parentID: "user", time: { created: NOW + 1 } }, parts: [] },
      ] };
    } } } });
    await expect(plugin.tool.mobilework_search.execute(input, { ...context, messageID: "assistant", abort: controller.signal })).rejects.toThrow("SEARCH_ACCESS_DENIED");
    const policy = await MobileworkBuiltinToolPolicy();
    await expect(policy["tool.execute.before"]({ tool: "websearch" })).rejects.toThrow("SEARCH_ACCESS_DENIED");
  });

  test("plugin passes the real session id through the v2 SDK before calling the search service", async () => {
    const sessionID = "ses_sdk_contract";
    const requests: URL[] = [];
    const client = createOpencodeClient({ baseUrl: "http://engine.test", fetch: makeFetch(async url => {
      requests.push(url);
      if (url.pathname === `/session/${sessionID}/message`) return Response.json([
        { info: { id: "user", sessionID, role: "user", time: { created: NOW } }, parts: [{ type: "text", text: "万象棋是什么" }] },
        { info: { id: "assistant", sessionID, role: "assistant", parentID: "user", time: { created: NOW + 1 } }, parts: [] },
      ]);
      if (url.pathname === "/log") return Response.json(true);
      return Response.json({ message: "unexpected engine request" }, { status: 500 });
    }) });
    let serviceCalls = 0;
    const plugin = await createSearchPlugin({
      env: { MOBILEWORK_SERVER_URL: "http://127.0.0.1:1234", MOBILEWORK_SERVER_TOKEN: "local-token" },
      fetcher: makeFetch(async url => {
        serviceCalls++;
        expect(url.pathname).toBe("/search");
        return Response.json(formatError(new SearchError("SEARCH_ACCESS_DENIED")), { status: 403 });
      }),
    })({ client });
    await expect(plugin.tool.mobilework_search.execute(
      { query: "万象棋 是什么", scope: "web", count: 5 },
      { ...context, sessionID, messageID: "assistant", abort: signal() },
    )).rejects.toThrow("SEARCH_ACCESS_DENIED");
    const transcriptRequest = requests.find(url => url.pathname.endsWith("/message"));
    expect(transcriptRequest?.pathname).toBe(`/session/${sessionID}/message`);
    expect(transcriptRequest?.searchParams.get("directory")).toBe(context.directory);
    expect(serviceCalls).toBe(1);
  });

  test("plugin sanitizes session read failures and never calls the search service", async () => {
    const diagnostics: Record<string, unknown>[] = [];
    let serviceCalls = 0;
    const plugin = await createSearchPlugin({
      env: { MOBILEWORK_SERVER_URL: "http://127.0.0.1:1234", MOBILEWORK_SERVER_TOKEN: "local-token" },
      diagnostic: value => diagnostics.push(value),
      fetcher: makeFetch(async () => { serviceCalls++; return Response.json({}); }),
    })({ client: { session: { messages: async () => {
      const error = new Error("private-engine-url and validation details");
      error.name = "ZodError";
      throw error;
    } } } });
    await expect(plugin.tool.mobilework_search.execute(
      { query: "万象棋 是什么" },
      { ...context, messageID: "assistant", abort: signal() },
    )).rejects.toThrow("SEARCH_CONTEXT_UNAVAILABLE: 无法读取本轮搜索所需的会话上下文，未发起检索。");
    expect(serviceCalls).toBe(0);
    expect(diagnostics[0]).toMatchObject({ code: "SEARCH_CONTEXT_UNAVAILABLE", sessionReadError: "ZodError" });
    expect(JSON.stringify(diagnostics)).not.toContain("private-engine-url");
    expect(JSON.stringify(diagnostics)).not.toContain("万象棋");
  });
});
