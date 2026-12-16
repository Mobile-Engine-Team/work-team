import { expect, test } from "bun:test";
import { createSearchPlugin } from "./search-tool-core.js";
import { prepareSearchTurn, type SearchToolContext, type SearchTranscriptClient } from "./search-turn-core.js";
import { createSearchService } from "../search-service.js";
import { formatError } from "../errors.js";
import { SearchError } from "../search-errors.js";
import { SEARCH_POLICY, type SearchRequest, type SearchToolRequest, type SearchPolicy } from "@openwork/types/search-contract";

const cutoff = Date.parse("2026-09-12T11:55:28.572+08:00");
const clock = (instant = cutoff, timezone = "Asia/Shanghai") => ({ iso: new Date(instant).toISOString(), unixMs: instant, timezone, utcOffset: "+08:00" });
const ordinary: SearchRequest = { query: "科技新闻", scope: "news", count: 1 };
const request: SearchToolRequest = { ...ordinary, freshness: "today", timeZone: "Asia/Shanghai" };
type Part = { type: string; text?: string; synthetic?: boolean; tool?: string; callID?: string; state?: { status: string; input?: unknown; output?: string; error?: string; metadata?: Record<string, unknown>; time?: { start: number; end?: number } } };
type Message = { info: { id: string; sessionID: string; role: "user" | "assistant"; parentID?: string; time: { created: number } }; parts: Part[] };
const pendingParts = new WeakMap<SearchToolContext, Part>();

function fixture(text = "帮我搜索一下今天的新闻", sessionID = "session") {
  let sequence = 0;
  let parentID = "";
  const messages: Message[] = [];
  const add = (role: "user" | "assistant", parts: Part[]) => {
    const id = `msg_${String(++sequence).padStart(4, "0")}`;
    const message: Message = { info: { id, sessionID, role, parentID: role === "assistant" ? parentID : undefined, time: { created: cutoff + sequence } }, parts };
    messages.push(message);
    if (role === "user") parentID = id;
    return message;
  };
  const user = (value: string, synthetic = false) => add("user", [{ type: "text", text: value, synthetic }]);
  const tick = (value = clock()) => add("assistant", [{ type: "tool", tool: "local_time", state: { status: "completed", input: {}, output: JSON.stringify(value) } }]);
  const call = (input: SearchToolRequest = request, instant = cutoff) => {
    const part: Part = { type: "tool", tool: "mobilework_search", callID: `call_${sequence}`, state: { status: "error", input, error: "SEARCH_TIME_REQUIRED: fixture", time: { start: instant } } };
    const message = add("assistant", [part]);
    const context: SearchToolContext = {
      sessionID, messageID: message.info.id, callID: part.callID!, directory: "D:/fixture", abort: new AbortController().signal,
    };
    pendingParts.set(context, part);
    return { context, message, part };
  };
  user(text);
  const client: { session: SearchTranscriptClient["session"] } = { session: { messages: async (params, options) => {
    expect(params).toEqual({ sessionID, directory: "D:/fixture" });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    return { data: messages };
  } } };
  return { messages, user, tick, call, client };
}

async function harness(policy: SearchPolicy["newsTimePolicy"] = "unverified", items = 1) {
  const bodies: SearchRequest[] = [];
  let upstream = 0;
  const service = createSearchService({
    policy: { ...SEARCH_POLICY, newsTimePolicy: policy },
    resolveApiKey: () => "fixture-key",
    now: () => cutoff + 1000,
    fetcher: Object.assign(async () => { upstream++; return Response.json({ errno: 0, items: Array.from({ length: items }, (_, i) => ({ title: "Fixture", url: `https://example.com/${i}`, time: Math.floor(cutoff / 1000), type: "engine", from: "news_onebox", summary: "Fixture" })) }); }, { preconnect: fetch.preconnect }),
  });
  const realFactory = createSearchPlugin({ now: () => cutoff + 1000, env: { MOBILEWORK_SERVER_URL: "http://127.0.0.1:1234", MOBILEWORK_SERVER_TOKEN: "fixture-token" }, fetcher: Object.assign(async (_url: string | URL | Request, init?: RequestInit) => {
    const envelope = JSON.parse(String(init?.body));
    bodies.push(envelope.input);
    try { return Response.json(await service.search(envelope, init?.signal ?? new AbortController().signal)); }
    catch (error) { if (!(error instanceof SearchError)) throw error; return Response.json(formatError(error), { status: 422 }); }
  }, { preconnect: fetch.preconnect }) });
  const factory = async (options: Parameters<typeof realFactory>[0]) => {
    const plugin = await realFactory(options);
    const execute = plugin.tool.mobilework_search.execute;
    // Mirror the real engine's completed/error persistence (no custom metadata).
    plugin.tool.mobilework_search.execute = async (input, context) => {
      const part = pendingParts.get(context);
      if (!part) throw new Error("missing fixture call");
      const time = part.state?.time;
      part.state = { status: "running", input, time };
      try { const output = await execute(input, context); part.state = { status: "completed", input, output, time }; return output; }
      catch (error) { part.state = { status: "error", input, error: String(error), time }; throw error; }
    };
    return plugin;
  };
  return { bodies, upstream: () => upstream, factory };
}

test("finance task as-of dates never restrict background, trading-date or financial-period searches", async () => {
  const h = await harness();
  const f = fixture("请对中国移动（600941）进行深度投研，并给出今日操作建议。trade_date=2026-09-11 current_date=2026-09-12");
  const plugin = await h.factory({ client: f.client });
  for (const query of ["中国移动 600941 A股 股票代码 公司简介", "中国移动 2026-09-11 收盘价", "中国移动 2026 半年报 AI 数字化"]) {
    const input: SearchToolRequest = { query, scope: "web", count: 5 };
    const result = JSON.parse(await plugin.tool.mobilework_search.execute(input, f.call(input).context));
    expect(result.requestedTimeRange).toBeNull();
  }
  expect(h.bodies.every(body => body.timeRange === undefined)).toBe(true);
  expect(h.upstream()).toBe(3);
});

test("explicit freshness uses trusted engine tool start without local_time; absolute ranges stay intact", () => {
  const f = fixture();
  expect(prepareSearchTurn(f.messages, request, f.call().context)).toEqual({
    ...ordinary, timeRange: { start: "2026-09-11T16:00:00.000Z", end: "2026-09-12T03:55:28.572Z" },
  });
  const absolute = { ...ordinary, timeRange: { start: "2026-09-11T00:00:00+08:00", end: "2026-09-11T23:59:59+08:00" } };
  expect(prepareSearchTurn(f.messages, absolute, f.call(absolute).context).timeRange).toEqual(absolute.timeRange);
});

test("freshness makes one upstream request without a prerequisite and ignores parallel model clock output", async () => {
  const h = await harness("rolling_days"); const f = fixture();
  const plugin = await h.factory({ client: f.client });
  const parallel = f.call();
  parallel.message.parts.push({ type: "tool", tool: "local_time", state: { status: "completed", output: JSON.stringify(clock(cutoff + 86400000)) } });
  const output = JSON.parse(await plugin.tool.mobilework_search.execute(request, parallel.context));
  expect(output.returnedCount).toBe(1);
  expect(h.bodies).toHaveLength(1); expect(h.upstream()).toBe(1);
  expect(h.bodies[0]?.timeRange?.end).toBe(clock().iso);
});

test("fatal date errors stop only the same normalized query; dropping its dates or changing scope cannot bypass the stop", async () => {
  const h = await harness(); const f = fixture(); f.tick();
  const plugin = await h.factory({ client: f.client });
  await expect(plugin.tool.mobilework_search.execute(request, f.call().context)).rejects.toThrow("SEARCH_TIME_FILTER_UNVERIFIED");
  const dropped: SearchToolRequest = { ...ordinary, query: "  科技新闻  ", scope: "web" };
  await expect(plugin.tool.mobilework_search.execute(dropped, f.call(dropped).context)).rejects.toThrow("SEARCH_QUERY_STOPPED");
  const background: SearchToolRequest = { query: "中国移动 公司简介", scope: "web", count: 5 };
  const result = JSON.parse(await plugin.tool.mobilework_search.execute(background, f.call(background).context));
  expect(result.requestedTimeRange).toBeNull();
  const otherNews = { ...request, query: "通信行业新闻" };
  await expect(plugin.tool.mobilework_search.execute(otherNews, f.call(otherNews).context)).rejects.toThrow("SEARCH_TIME_FILTER_UNVERIFIED");
  expect(h.bodies).toHaveLength(3); expect(h.upstream()).toBe(1);
});

test("query stop survives reconstruction and synthetic continuation; a real user turn resets it", async () => {
  const h = await harness(); const f = fixture(); f.tick();
  let plugin = await h.factory({ client: f.client });
  await expect(plugin.tool.mobilework_search.execute(request, f.call().context)).rejects.toThrow("SEARCH_TIME_FILTER_UNVERIFIED");
  f.user("Continue if you have next steps", true);
  plugin = await (await harness()).factory({ client: f.client });
  await expect(plugin.tool.mobilework_search.execute(ordinary, f.call(ordinary).context)).rejects.toThrow("SEARCH_QUERY_STOPPED");
  f.user("现在不限制日期，继续查询");
  plugin = await h.factory({ client: f.client });
  const result = JSON.parse(await plugin.tool.mobilework_search.execute(ordinary, f.call(ordinary).context));
  expect(result.requestedTimeRange).toBeNull(); expect(h.upstream()).toBe(1);
});

test("legacy inferred dates and whole-turn errors do not impose restrictions on an undated query", () => {
  const f = fixture();
  const previous = f.call(ordinary);
  previous.part.state = { status: "error", input: ordinary, error: "SEARCH_TURN_STOPPED: legacy" };
  expect(prepareSearchTurn(f.messages, ordinary, f.call(ordinary).context)).toEqual(ordinary);
  const explicit = { ...ordinary, timeRange: { start: "2026-09-12T00:00:00+08:00", end: "2026-09-12T10:00:00+08:00" } };
  previous.part.state = { status: "error", input: explicit, error: "SEARCH_TIME_FILTER_UNVERIFIED: legacy" };
  expect(() => prepareSearchTurn(f.messages, ordinary, f.call(ordinary).context)).toThrow("SEARCH_QUERY_STOPPED");
});

test("format, scope, future cutoff and timezone errors can be corrected in the same query", async () => {
  const h = await harness("rolling_days"); const f = fixture(); f.tick();
  const plugin = await h.factory({ client: f.client });
  const noZone = { ...ordinary, timeRange: { start: "2026-09-12T00:00:00", end: "2026-09-12T10:00:00" } };
  await expect(plugin.tool.mobilework_search.execute(noZone, f.call(noZone).context)).rejects.toThrow("SEARCH_INVALID_REQUEST");
  const web: SearchToolRequest = { ...request, scope: "web" };
  await expect(plugin.tool.mobilework_search.execute(web, f.call(web).context)).rejects.toThrow("SEARCH_TIME_SCOPE_UNSUPPORTED");
  const future = { ...ordinary, timeRange: { start: "2026-09-12T00:00:00+08:00", end: "2026-09-12T12:00:00+08:00" } };
  await expect(plugin.tool.mobilework_search.execute(future, f.call(future).context)).rejects.toThrow("SEARCH_TIME_RANGE_IN_FUTURE");
  const invalidZone = { ...request, timeZone: "Mars/Olympus" };
  await expect(plugin.tool.mobilework_search.execute(invalidZone, f.call(invalidZone).context)).rejects.toThrow("SEARCH_TIME_ZONE_INVALID");
  const result = JSON.parse(await plugin.tool.mobilework_search.execute(request, f.call().context));
  expect(result.returnedCount).toBe(1); expect(h.upstream()).toBe(1);
});

test("tool-only arguments are validated and never forwarded to the server", async () => {
  const h = await harness("rolling_days"); const f = fixture(); f.tick();
  const plugin = await h.factory({ client: f.client });
  for (const input of [
    { ...request, timeRange: { start: clock().iso, end: clock().iso } },
    { ...ordinary, timeZone: "UTC" },
    { ...ordinary, freshness: "8d" },
  ]) {
    await expect(plugin.tool.mobilework_search.execute(input, f.call().context)).rejects.toThrow("SEARCH_INVALID_REQUEST");
  }
  await plugin.tool.mobilework_search.execute(request, f.call().context);
  expect(h.bodies).toHaveLength(1);
  expect(h.bodies[0]).not.toHaveProperty("freshness");
  expect(h.bodies[0]).not.toHaveProperty("timeZone");
});

test("successful dates freeze only for that query; an independent query uses its own internal start", async () => {
  const h = await harness("rolling_days"); const f = fixture(); f.tick();
  const plugin = await h.factory({ client: f.client });
  const first = JSON.parse(await plugin.tool.mobilework_search.execute(request, f.call().context));
  f.tick(clock(cutoff + 2));
  const second = JSON.parse(await plugin.tool.mobilework_search.execute(ordinary, f.call(ordinary).context));
  expect(second.requestedTimeRange).toEqual(first.requestedTimeRange);
  const other = { ...request, query: "AI 新闻" };
  const third = JSON.parse(await plugin.tool.mobilework_search.execute(other, f.call(other, cutoff + 2).context));
  expect(third.requestedTimeRange.end).toBe(clock(cutoff + 2).iso);
  const yesterday: SearchToolRequest = { ...request, freshness: "yesterday" };
  expect(prepareSearchTurn(f.messages, yesterday, f.call(yesterday).context).timeRange?.end).toBe("2026-09-11T15:59:59.999Z");
});

test("partial and empty results are valid outcomes, never a whole-query or whole-turn stop", async () => {
  for (const items of [0, 1]) {
    const h = await harness("rolling_days", items); const f = fixture(); f.tick();
    const plugin = await h.factory({ client: f.client });
    const limited = { ...request, count: 10 };
    const first = JSON.parse(await plugin.tool.mobilework_search.execute(limited, f.call(limited).context));
    expect(first.returnedCount).toBe(items);
    await plugin.tool.mobilework_search.execute(request, f.call().context);
    const independent = { ...ordinary, query: "公司背景资料" };
    await plugin.tool.mobilework_search.execute(independent, f.call(independent).context);
    expect(h.upstream()).toBe(3);
  }
});

test("previous-turn, invalid and failed model clocks are ignored; missing trusted transcript fails closed", () => {
  const f = fixture("查询资料"); f.tick(); f.user("搜索今天新闻");
  expect(prepareSearchTurn(f.messages, request, f.call().context).timeRange?.end).toBe(clock().iso);
  f.tick({ ...clock(), iso: "bad" });
  expect(prepareSearchTurn(f.messages, request, f.call().context).timeRange?.end).toBe(clock().iso);
  const bad = f.tick(); if (bad.parts[0]?.state) bad.parts[0].state.status = "error";
  expect(prepareSearchTurn(f.messages, request, f.call().context).timeRange?.end).toBe(clock().iso);
  expect(() => prepareSearchTurn([], request, f.call().context)).toThrow("SEARCH_CONTEXT_UNAVAILABLE");
});

test("explicit freshness supports host or requested zones, exact rolling durations and DST midnight", () => {
  const cases: { freshness: SearchToolRequest["freshness"]; instant: number; hostZone: string; timeZone?: string; start: string; end: string }[] = [
    { freshness: "7d", instant: cutoff, hostZone: "Asia/Shanghai", start: "2026-09-05T03:55:28.572Z", end: clock().iso },
    { freshness: "1d", instant: cutoff, hostZone: "UTC", start: "2026-09-11T03:55:28.572Z", end: clock().iso },
    { freshness: "today", instant: cutoff, hostZone: "Asia/Shanghai", timeZone: "UTC", start: "2026-09-12T00:00:00.000Z", end: clock().iso },
    { freshness: "today", instant: cutoff, hostZone: "UTC", timeZone: "+05:30", start: "2026-09-11T18:30:00.000Z", end: clock().iso },
    { freshness: "yesterday", instant: cutoff, hostZone: "Asia/Shanghai", start: "2026-09-10T16:00:00.000Z", end: "2026-09-11T15:59:59.999Z" },
    { freshness: "today", instant: Date.parse("2026-03-08T16:00:00Z"), hostZone: "UTC", timeZone: "America/New_York", start: "2026-03-08T05:00:00.000Z", end: "2026-03-08T16:00:00.000Z" },
    { freshness: "today", instant: Date.parse("2026-09-12T00:00:00.001+08:00"), hostZone: "Asia/Shanghai", start: "2026-09-11T16:00:00.000Z", end: "2026-09-11T16:00:00.001Z" },
  ];
  for (const item of cases) {
    const f = fixture("今日操作建议，含过去三十天财报数据");
    const input = { ...ordinary, freshness: item.freshness, timeZone: item.timeZone };
    expect(prepareSearchTurn(f.messages, input, f.call(input, item.instant).context, clock(item.instant, item.hostZone)).timeRange).toEqual({ start: item.start, end: item.end });
  }
});

test("reused call IDs cannot hide a preceding error for the same dated query", () => {
  const f = fixture(); f.tick();
  const previous = f.call();
  previous.part.state = { status: "error", input: request, error: "SEARCH_TIME_FILTER_UNVERIFIED: fixture" };
  const current = f.call(); current.context.callID = previous.context.callID; current.part.callID = previous.context.callID;
  expect(() => prepareSearchTurn(f.messages, request, current.context)).toThrow("SEARCH_QUERY_STOPPED");
});

test("all independent searches start in one session; date errors stay query-scoped", async () => {
  const h = await harness(); const f = fixture(); f.tick();
  const other = fixture("公司资料", "other-session");
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let transcriptReads = 0;
  const plugin = await h.factory({ client: { session: { messages: async ({ sessionID }) => { transcriptReads++; await gate; return { data: sessionID === "other-session" ? other.messages : f.messages }; } } } });
  const queries = Array.from({ length: 24 }, (_, i) => ({ ...request, query: `独立新闻 ${i}` }));
  const tasks = queries.map(input => plugin.tool.mobilework_search.execute(input, f.call(input).context));
  const otherTask = plugin.tool.mobilework_search.execute(ordinary, other.call(ordinary).context);
  const settled = Promise.allSettled(tasks);
  const startedBeforeAnyCompleted = transcriptReads;
  release();
  for (const outcome of await settled) {
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") expect(String(outcome.reason)).toContain("SEARCH_TIME_FILTER_UNVERIFIED");
  }
  await otherTask;
  expect(startedBeforeAnyCompleted).toBe(25);
  await expect(plugin.tool.mobilework_search.execute(queries[0], f.call(queries[0]).context)).rejects.toThrow("SEARCH_QUERY_STOPPED");
  const independent = { ...ordinary, query: "公司简介" };
  await plugin.tool.mobilework_search.execute(independent, f.call(independent).context);
  expect(h.bodies).toHaveLength(26); expect(h.upstream()).toBe(2);
});

test("cancelling one search does not block concurrent or later searches in the same session", async () => {
  const h = await harness(); const f = fixture();
  const waiting: Array<() => void> = [];
  const plugin = await h.factory({ client: { session: { messages: () => new Promise(resolve => {
    waiting.push(() => resolve({ data: f.messages }));
  }) } } });
  const controller = new AbortController();
  const firstContext = f.call(ordinary).context; firstContext.abort = controller.signal;
  const tasks = [plugin.tool.mobilework_search.execute(ordinary, firstContext)];
  for (let i = 1; i < 24; i++) tasks.push(plugin.tool.mobilework_search.execute(ordinary, f.call(ordinary).context));
  const startedBeforeCancellation = waiting.length;
  controller.abort(); waiting.shift()?.();
  tasks.push(plugin.tool.mobilework_search.execute(ordinary, f.call(ordinary).context));
  const settled = Promise.allSettled(tasks);
  waiting.forEach(resolve => resolve());
  const outcomes = await settled;
  expect(startedBeforeCancellation).toBe(24);
  expect(outcomes[0].status).toBe("rejected");
  if (outcomes[0].status === "rejected") expect(String(outcomes[0].reason)).toContain("SEARCH_CANCELLED");
  for (const outcome of outcomes.slice(1)) expect(outcome.status).toBe("fulfilled");
  expect(h.upstream()).toBe(24);
});

test("duplicate dated queries still wait for the same query already in flight", () => {
  const f = fixture(); f.tick();
  const previous = f.call(); previous.part.state = { status: "running", input: request };
  expect(() => prepareSearchTurn(f.messages, request, f.call().context)).toThrow("SEARCH_TURN_BUSY");
});

test("correctable errors retain the first tool start after reconstruction and synthetic continuation", async () => {
  const h = await harness("rolling_days"), f = fixture();
  const web = { ...request, scope: "web" as const };
  const first = f.call(web);
  const plugin = await h.factory({ client: f.client });
  await expect(plugin.tool.mobilework_search.execute(web, first.context)).rejects.toThrow("SEARCH_TIME_SCOPE_UNSUPPORTED");
  f.user("继续完成", true);
  const resumed = await h.factory({ client: f.client });
  const output = JSON.parse(await resumed.tool.mobilework_search.execute(request, f.call(request, cutoff + 500).context));
  expect(output.requestedTimeRange.end).toBe(clock().iso);
  expect(h.upstream()).toBe(1);
  f.user("重新搜索今天新闻");
  const next = JSON.parse(await resumed.tool.mobilework_search.execute(request, f.call(request, cutoff + 700).context));
  expect(next.requestedTimeRange.end).toBe(clock(cutoff + 700).iso);
});

test("legacy errors without tool timing use trusted assistant creation; unrelated sessions cannot set dates", () => {
  const f = fixture(), first = f.call();
  first.part.state = { status: "error", input: request, error: "SEARCH_TIME_REQUIRED: legacy" };
  const resumed = f.call(request, cutoff + 900);
  const mixed = [...fixture("其他任务", "another-session").messages, ...f.messages];
  expect(prepareSearchTurn(mixed, request, resumed.context, clock(cutoff + 1000)).timeRange?.end)
    .toBe(new Date(first.message.info.time.created).toISOString());
});
