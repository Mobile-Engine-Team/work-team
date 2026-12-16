import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { contextDisplayCapacity, contextBreakdown, measureContextRequest, effectiveContextMessages, projectContextMessages, prepareContextRequest, assertContextUsageRequest, recordContextRequest as saveContextRequest, readContextUsage, clearContextRequests, setContextUsagePersistence } from "./context-usage.mjs";
import { recordPromptCalibration, estimatePromptTokens, clearPromptCalibration } from "./prompt-token-estimator.mjs";
import { resolveModelLimit } from "./model-limits.mjs";

const recordContextRequest = input => saveContextRequest(prepareContextRequest(input));
const model = { id: "moma-coding-auto", modelId: "moma/coding-auto", officialRemote: true, limit: { input: 163840, output: 32768 } };
const assistant = (id, tokens, extra = {}) => ({ info: { id, role: "assistant", providerID: model.id, modelID: model.modelId, time: { created: 1, completed: 2 }, tokens, finish: "stop", ...extra }, parts: [{ type: "text", text: "回答" }] });
beforeEach(() => { setContextUsagePersistence(null); clearContextRequests(); clearPromptCalibration(); });

function persistenceFixture() {
  const data = new Map();
  const deleted = new Set();
  return {
    read: (id) => data.get(id), isDeleted: (id) => deleted.has(id),
    saveObservation: (id, observation) => data.set(id, { ...data.get(id), observation: structuredClone(observation) }),
    saveSnapshot: (id, snapshot) => data.set(id, { ...data.get(id), snapshot: structuredClone(snapshot) }),
    remove: (id) => { data.delete(id); deleted.add(id); },
  };
}

test("重启恢复真实 usage 分类；消息或供应商不匹配不借用旧分类", () => {
  const store = persistenceFixture();
  setContextUsagePersistence(store);
  recordContextRequest({ sessionId: "s", messageId: "u", agent: "mobilework", modelId: model.modelId, providerId: model.id, payload: { messages: [{ role: "system", content: "系统" }] }, startedAt: 1 });
  const messages = [assistant("02", { input: 1000, output: 50 }, { parentID: "u" })];
  const read = (items = messages, models = [model]) => readContextUsage({ sessionId: "s", models, messages: items });
  const before = read();
  assert.ok(before.breakdown.length);
  setContextUsagePersistence(store);
  assert.deepEqual(read(), before);
  assert.deepEqual(read([assistant("03", { input: 2000 }, { parentID: "another" })]).breakdown, []);
  assert.deepEqual(read([assistant("04", { input: 2000 }, { parentID: "u", providerID: "other" })], [{ ...model, id: "other" }]).breakdown, []);
  store.remove("s");
  assert.equal(read(), null);
});

test("摘要完成快照跨重启保持估算；真实 usage 到达后替换，内部校准仍为空", () => {
  const store = persistenceFixture();
  setContextUsagePersistence(store);
  recordPromptCalibration(model.modelId, 8000, 2000);
  recordContextRequest({ sessionId: "s", messageId: "u", agent: "mobilework", modelId: model.modelId, providerId: model.id, payload: { messages: [{ role: "system", content: "系统内容" }] }, startedAt: 1 });
  const summary = assistant("04", { input: 90000, output: 300 }, { summary: true });
  const read = (messages) => readContextUsage({ sessionId: "s", models: [model], messages });
  const before = read([summary]);
  assert.equal(before.source, "compaction");
  clearPromptCalibration();
  setContextUsagePersistence(store);
  assert.equal(estimatePromptTokens(model.modelId, 8000), null);
  assert.deepEqual(read([summary]), before);
  const next = read([summary, assistant("05", { input: 2000, output: 10 }, { parentID: "new" })]);
  assert.equal(next.used, 2010);
  assert.equal(next.source, "usage");
  assert.deepEqual(next.breakdown, []);
});

test("七个官方模型严格匹配，仅展示补 8192", () => {
  for (const [id, modelId, input, output] of /** @type {Array<[string, string, number, number]>} */ ([
    ["moma-coding-auto", "moma/coding-auto", 163840, 32768],
    ["moma-glm52-w4a8", "moma/glm52-w4a8", 163840, 32768],
    ["moma-test-sensenova-6-8-flash-lite", "test_sensenova-6.8-flash-lite", 131072, 65536],
    ["moma-dsv4", "moma/dsv4", 221184, 32768],
    ["moma-jiutian-lan-236b", "jiutian-lan-236b", 221184, 32768],
    ["moma-jiutian236b-test", "jiutian236b-test", 221184, 32768],
    ["juzhi-glm5-2", "GLM5.2", 163840, 32768],
  ])) {
    const config = { id, modelId, limit: { input, output }, officialRemote: true };
    const before = resolveModelLimit(modelId, config.limit, true);
    assert.equal(contextDisplayCapacity(config), input + output + 8192);
    assert.deepEqual(resolveModelLimit(modelId, config.limit, true), before);
    assert.equal(contextDisplayCapacity({ ...config, id: "custom" }), input + output);
  }
  assert.equal(contextDisplayCapacity({ ...model, modelId: "MOMA/CODING-AUTO" }), 196608);
  assert.equal(contextDisplayCapacity({ ...model, officialRemote: false }), 163840);
  assert.equal(contextDisplayCapacity({ ...model, id: "moma-other" }), 196608);
});

test("分类以字符计量且互斥，已加载技能与 MCP 返回不混入工具定义", () => {
  const payload = { messages: [
    { role: "system", content: "系统<available_skills>技能清单</available_skills>" },
    { role: "user", content: "任务" },
    { role: "assistant", tool_calls: [{ id: "skill1", function: { name: "skill", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "skill1", content: "技能正文" },
    { role: "tool", tool_call_id: "mcp1", content: "连接器返回内容" },
  ], tools: [
    { type: "function", function: { name: "read", description: "读取" } },
    { type: "function", function: { name: "office_list", description: "连接器" } },
  ] };
  const measured = measureContextRequest(payload, ["office"]);
  assert.ok(measured.counts.skills > 0);
  assert.equal(measured.counts.mcp, JSON.stringify(payload.tools[1]).length);
  assert.equal(Object.values(measured.counts).reduce((a, b) => a + b, 0), [...payload.messages, ...payload.tools].reduce((sum, x) => sum + JSON.stringify(x).length, 0));
  assert.equal(contextBreakdown(measured.counts).reduce((sum, x) => sum + Math.round(x.percent * 10), 0), 1000);
  assert.deepEqual(contextBreakdown({}), []);
  assert.ok(!JSON.stringify(measured).includes("技能正文"));
});

test("最近一次 usage 加回缓存桶，不累计历史调用或摘要消耗", () => {
  const usage = readContextUsage({ sessionId: "main", models: [model], messages: [
    assistant("01", { input: 80000, output: 5000 }),
    assistant("02", { input: 1000, output: 20, reasoning: 30, cache: { read: 4000, write: 200 } }),
  ] });
  assert.equal(usage.used, 5250);
  assert.equal(usage.capacity, 204800);
  assert.equal(usage.source, "usage");
});

test("完成摘要立即计算有效消息，保留 tail、剔除旧历史，不等待下一次 usage", () => {
  const old = { info: { id: "01", role: "user" }, parts: [{ type: "text", text: "旧历史".repeat(20000) }] };
  const tail = { info: { id: "03", role: "user" }, parts: [{ type: "text", text: "保留请求" }] };
  const marker = { info: { id: "05", role: "user" }, parts: [{ type: "compaction", tail_start_id: "03" }] };
  const summary = assistant("06", { input: 100000, output: 1000 }, { summary: true, parentID: "05" });
  const messages = [old, assistant("02", { input: 90000, output: 1000 }), tail, assistant("04", { input: 92000, output: 1000 }), marker, summary];
  const projection = effectiveContextMessages(messages);
  assert.deepEqual(projection.map((x) => x.info.id), ["06", "03", "04"]);
  assert.ok(!JSON.stringify(projectContextMessages(projection)).includes("旧历史"));
  recordPromptCalibration(model.modelId, 10000, 2000);
  recordContextRequest({ sessionId: "main", messageId: "03", agent: "mobilework", providerId: model.id, modelId: model.modelId, payload: { messages: [{ role: "system", content: "系统" }], tools: [] }, mcpNames: [], startedAt: 1 });
  const usage = readContextUsage({ sessionId: "main", models: [model], messages });
  assert.equal(usage.source, "compaction");
  assert.ok(usage.used > 0 && usage.used < 1000);
  assert.ok(usage.breakdown.some((x) => x.source === "system"));
  const next = readContextUsage({ sessionId: "main", models: [model], messages: [...messages, assistant("07", { input: 2000, output: 100 })] });
  assert.equal(next.used, 2100);
  assert.equal(next.source, "usage");
});

test("压缩失败不使用未完成摘要；没有 tail 时只保留摘要及之后内容", () => {
  const original = assistant("01", { input: 10000, output: 20 });
  const failed = assistant("03", { input: 8000, output: 10 }, { summary: true, error: { name: "failure" } });
  assert.equal(readContextUsage({ sessionId: "s", models: [model], messages: [original, failed] }).used, 10020);
  const summary = assistant("04", { input: 8000 }, { summary: true });
  assert.deepEqual(effectiveContextMessages([original, summary]), [summary]);
  assert.deepEqual(readContextUsage({ sessionId: "old", models: [model], messages: [original, summary] }).breakdown, []);
});

test("子会话独立、标题和压缩请求不覆盖主会话的分类", () => {
  const input = { sessionId: "main", messageId: "u", agent: "mobilework", modelId: model.modelId, providerId: model.id, mcpNames: [], payload: { messages: [{ role: "system", content: "主会话" }] }, startedAt: 1 };
  recordContextRequest(input);
  for (const agent of ["title", "compaction", "summary"]) recordContextRequest({ ...input, agent, payload: { messages: [] }, startedAt: 2 });
  recordContextRequest({ ...input, sessionId: "child", payload: { messages: [] }, startedAt: 3 });
  assert.ok(readContextUsage({ sessionId: "main", models: [model], messages: [assistant("a", { input: 10, output: 2 })] }).breakdown.length > 0);
  assert.deepEqual(readContextUsage({ sessionId: "other", models: [model], messages: [assistant("a", { input: 10, output: 2 })] }).breakdown, []);
});

test("auto 按实际请求绑定模型展示，包含 VIP GLM5.2", () => {
  const vip = { ...model, id: "juzhi-glm5-2", modelId: "GLM5.2" };
  recordContextRequest({ sessionId: "s", messageId: "u", agent: "mobilework", providerId: vip.id, modelId: vip.modelId, payload: { messages: [] }, mcpNames: [], startedAt: 1 });
  const usage = readContextUsage({ sessionId: "s", models: [model, vip], messages: [assistant("a", { input: 100, output: 10 }, { providerID: "mw-auto", modelID: "auto" })] });
  assert.equal(usage.capacity, 204800);
});

test("展示校准保留最小比值；缺样本、异常样本不会污染比例", () => {
  assert.equal(estimatePromptTokens("m", 6000), null);
  recordPromptCalibration("m", 3000, 999);
  assert.equal(estimatePromptTokens("m", 6000), null);
  recordPromptCalibration("M", 6000, 2000);
  recordPromptCalibration("m", 8000, 2000);
  assert.deepEqual(estimatePromptTokens("m", 6000), { tokens: 2000, ratio: 3 });
  recordPromptCalibration("m", 10, 2000);
  assert.equal(estimatePromptTokens("m", 6000).ratio, 3);
});

test("技能工具中的名称与简介归技能，调用说明和参数归工具，序列化字符不重计", () => {
  for (const newline of ["\n", "\r\n"]) {
    const catalog = ["## Available Skills", '- **report**: 写作 "报告" 与 C:\\资料', "- **search**: 搜索资料"].join(newline);
    const instructions = "加载匹配的技能。" + newline + newline;
    for (const nested of [true, false]) {
      const definition = { name: "skill", description: instructions + catalog, parameters: { type: "object", properties: { name: { type: "string" } } } };
      const tool = nested ? { type: "function", function: definition } : { type: "function", ...definition };
      const without = nested ? { ...tool, function: { ...definition, description: instructions } } : { ...tool, description: instructions };
      const payload = { messages: [], tools: [tool] };
      const before = JSON.stringify(payload);
      const measured = measureContextRequest(payload);
      assert.equal(measured.counts.tools, JSON.stringify(without).length);
      assert.equal(measured.counts.skills, JSON.stringify(tool).length - JSON.stringify(without).length);
      assert.deepEqual(measured.overheadCounts, measured.counts);
      assert.equal(JSON.stringify(payload), before);
    }
    const unrelated = { type: "function", function: { name: "read", description: instructions + catalog } };
    assert.equal(measureContextRequest({ tools: [unrelated] }).counts.skills, 0);
    assert.equal(measureContextRequest({ messages: [{ role: "user", content: catalog }] }).counts.skills, 0);
  }
});

test("技能正文压缩掉后仍保留静态技能目录，不沿用旧正文占比", () => {
  const tool = { type: "function", function: { name: "skill", description: "加载技能\n\n## Available Skills\n- **report**: 报告写作" } };
  const payload = { messages: [
    { role: "system", content: "系统说明" },
    { role: "assistant", tool_calls: [{ id: "s", function: { name: "skill", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "s", content: "已加载技能正文".repeat(500) },
  ], tools: [tool] };
  const measured = measureContextRequest(payload);
  recordContextRequest({ sessionId: "main", messageId: "01", agent: "mobilework", providerId: model.id, modelId: model.modelId, payload, mcpNames: [], startedAt: 1 });
  recordPromptCalibration(model.modelId, 10000, 2000);
  const marker = { info: { id: "03", role: "user" }, parts: [{ type: "compaction", auto: false }] };
  const summary = assistant("04", { input: 10000, output: 300 }, { summary: true, parentID: "03" });
  const usage = readContextUsage({ sessionId: "main", models: [model], messages: [
    assistant("02", { input: 12000, output: 100 }), marker, summary,
  ] });
  const skills = usage.breakdown.find((item) => item.source === "skills");
  assert.equal(usage.source, "compaction");
  assert.ok(skills.chars > 0);
  assert.equal(skills.chars, measured.overheadCounts.skills);
  assert.ok(skills.chars < measured.counts.skills);
  assert.equal(usage.breakdown.find((item) => item.source === "tools").chars, measured.overheadCounts.tools);
});

test("主会话子智能体定义归工具，调用及返回归消息，不合并独立子会话消耗", () => {
  const task = { type: "function", function: {
    name: "task", description: "启动子智能体。explore：搜索文件；general：处理复杂任务。",
    parameters: { type: "object", properties: { subagent_type: { type: "string", enum: ["general", "explore"] } } },
  } };
  const messages = [
    { role: "assistant", tool_calls: [{ id: "t", function: { name: "task", arguments: '{"subagent_type":"explore"}' } }] },
    { role: "tool", tool_call_id: "t", content: "子智能体返回主会话的结论" },
  ];
  const payload = { tools: [task], messages };
  const measured = measureContextRequest(payload);
  assert.equal(measured.counts.tools, JSON.stringify(task).length);
  assert.equal(measured.counts.messages, messages.reduce((sum, item) => sum + JSON.stringify(item).length, 0));
  assert.equal(measured.counts.skills, 0);
  const input = { messageId: "u", agent: "mobilework", modelId: model.modelId, providerId: model.id, mcpNames: [], startedAt: 1 };
  recordContextRequest({ ...input, sessionId: "main", payload });
  recordContextRequest({ ...input, sessionId: "child", payload: { messages: [{ role: "user", content: "子会话内部".repeat(10000) }] } });
  const usage = readContextUsage({ sessionId: "main", models: [model], messages: [assistant("a", { input: 1000, output: 50 })] });
  assert.equal(usage.used, 1050);
  assert.deepEqual(usage.breakdown, contextBreakdown(measured.counts));
});

test("自动压缩开始、失败和取消均保留最近完成读数，不依赖旧预算标记", () => {
  const previous = assistant("02", { input: 24000, output: 100 });
  const user = { info: { id: "03", role: "user" }, parts: [{ type: "file", mime: "image/png", url: "data:image/png;base64," + "A".repeat(1_220_000) }] };
  for (const contextBudget of [undefined, null, { tokens: 165888, providerID: model.id, modelID: model.modelId }]) {
    const marker = { info: { id: "04", role: "user" }, parts: [{ type: "compaction", auto: true, contextBudget }] };
    const read = messages => readContextUsage({ sessionId: "main", models: [model], messages });
    const original = read([previous]);
    assert.deepEqual(read([previous, user, marker]), original);
    const pending = assistant("05", { input: 999999 }, { summary: true, parentID: "04", time: { created: 11 } });
    assert.deepEqual(read([previous, user, marker, pending]), original);
    for (const name of ["failed", "MessageAbortedError"]) {
      const failed = assistant("05", { input: 999999 }, { summary: true, parentID: "04", error: { name } });
      assert.deepEqual(read([previous, user, marker, failed]), original);
    }
    const summary = assistant("06", { input: 90000 }, { summary: true, parentID: "04" });
    const compacted = read([previous, user, marker, summary]);
    assert.equal(compacted.source, "compaction");
    assert.ok(compacted.used < original.used);
    const next = assistant("07", { input: 6000, output: 500 });
    assert.equal(read([previous, user, marker, summary, next]).used, 6500);
  }
});

test("无历史读数时不把旧引擎预算或未完成消息当成用量", () => {
  const marker = { info: { id: "02", role: "user" }, parts: [{ type: "compaction", auto: true,
    contextBudget: { tokens: 180000, providerID: model.id, modelID: model.modelId } }] };
  const pending = assistant("01", { input: 150000, output: 1000 }, { time: { created: 1 } });
  assert.equal(readContextUsage({ sessionId: "s", models: [model], messages: [pending, marker] }), null);
});

test("手动压缩保持上一轮真实用量，不追加未请求消息；成功后更新压缩后估算", () => {
  const previous = assistant("01", { input: 20000, output: 500, reasoning: 300 });
  const tail = { info: { id: "02", role: "user" }, parts: [{ type: "text", text: "尚未请求的内容".repeat(1000) }] };
  const marker = { info: { id: "03", role: "user" }, parts: [{ type: "compaction", auto: false }] };
  const read = (messages) => readContextUsage({ sessionId: "main", models: [model], messages });
  const original = read([previous]);
  assert.deepEqual(read([previous, tail, marker]), original);
  const summary = assistant("04", { input: 999999, output: 2000 }, { summary: true, parentID: "03" });
  assert.equal(read([previous, tail, marker, summary]).source, "compaction");
  assert.notEqual(read([previous, tail, marker, summary]).used, 1001999);
});

test("已移除的代理预检缓存不覆盖手动压缩读数", () => {
  const store = persistenceFixture();
  setContextUsagePersistence(store);
  const summary = assistant("02", { input: 90000 }, { summary: true });
  const marker = { info: { id: "03", role: "user" }, parts: [{ type: "compaction", auto: false }] };
  const original = readContextUsage({ sessionId: "main", models: [model], messages: [summary] });
  const prepared = prepareContextRequest({ sessionId: "main", messageId: "03", agent: "mobilework", modelId: model.modelId, providerId: model.id,
    payload: { messages: [] }, mcpNames: [], startedAt: 10 });
  const { sessionId, ...observation } = prepared;
  // 直接构造升级前落盘结构，不经过会丢弃旧字段的准备包装器。
  store.saveObservation(sessionId, { ...observation, preflightTokens: 999999 });
  assert.equal(store.read("main").observation.preflightTokens, 999999);
  const after = readContextUsage({ sessionId: "main", models: [model], messages: [summary, marker] });
  assert.equal(after.source, original.source);
  assert.notEqual(after.used, 999999);
});

test("旧预算快照不覆盖上轮实报与分类；压缩后无分类估算也可跨重启恢复", () => {
  const store = persistenceFixture();
  setContextUsagePersistence(store);
  recordContextRequest({ sessionId: "s", messageId: "u", agent: "mobilework", providerId: model.id, modelId: model.modelId,
    startedAt: 1, payload: { messages: [{ role: "system", content: "上轮系统" }, { role: "user", content: "上轮消息" }] } });
  const previous = assistant("02", { input: 1000 }, { parentID: "u" });
  const original = readContextUsage({ sessionId: "s", models: [model], messages: [previous] });
  store.saveSnapshot("s", { fingerprint: "legacy-budget", usage: { ...original, used: 180000, source: "engine-budget", breakdown: [], messageId: "04" } });
  const marker = { info: { id: "04", role: "user" }, parts: [{ type: "compaction", auto: true }] };
  const read = messages => readContextUsage({ sessionId: "s", models: [model], messages });
  assert.deepEqual(read([previous, marker]), original);
  setContextUsagePersistence(store);
  assert.deepEqual(read([previous, marker]), original);

  setContextUsagePersistence(persistenceFixture());
  const summary = assistant("05", { input: 90000 }, { summary: true, parentID: "04" });
  recordPromptCalibration(model.modelId, 8000, 2000);
  const messages = [previous, marker, summary];
  const compacted = read(messages);
  assert.equal(compacted.source, "compaction");
  assert.deepEqual(compacted.breakdown, []);
  clearPromptCalibration();
  clearContextRequests();
  assert.deepEqual(read(messages), compacted);
});

test("请求统计转发前固定为数值，原报文后续变化不影响待保存观测", () => {
  const store = persistenceFixture();
  setContextUsagePersistence(store);
  const payload = { messages: [{ role: "system", content: "系统内容" }], tools: [] };
  const prepared = prepareContextRequest({ sessionId: "s", messageId: "u", agent: "mobilework", providerId: model.id, modelId: model.modelId, startedAt: 1, payload, mcpNames: [] });
  assert.equal("payload" in prepared, false);
  assert.equal("mcpNames" in prepared, false);
  assert.equal("agent" in prepared, false);
  const expected = structuredClone(prepared);
  payload.messages[0].content = "新内容".repeat(1000);
  assert.deepEqual(prepared, expected);
  saveContextRequest(prepared);
  const { sessionId, ...observation } = expected;
  assert.deepEqual(store.read(sessionId).observation, observation);
  for (const agent of ["compaction", "summary", "title", ""]) {
    assert.equal(prepareContextRequest({ sessionId: "s", messageId: "u", agent, payload, modelId: model.modelId, providerId: model.id, mcpNames: [], startedAt: 1 }), null);
  }
});

test("旧模型流晚完成不能写入下一服务的统计数据库", () => {
  const oldStore = persistenceFixture();
  const newStore = persistenceFixture();
  setContextUsagePersistence(oldStore);
  const old = prepareContextRequest({ sessionId: "old", messageId: "u", agent: "mobilework", providerId: model.id,
    modelId: model.modelId, startedAt: 1, payload: { messages: [] }, mcpNames: [] });
  setContextUsagePersistence(newStore);
  saveContextRequest(old);
  assert.equal(oldStore.read("old"), undefined);
  assert.equal(newStore.read("old"), undefined);
});

test("上下文查询拒绝畸形消息元素，允许有效空列表及未知扩展片段", () => {
  const message = { info: { id: "m", role: "assistant" }, parts: [{ type: "future-part" }] };
  assert.doesNotThrow(() => assertContextUsageRequest({ sessionId: "s", messages: [] }));
  assert.doesNotThrow(() => assertContextUsageRequest({ sessionId: "s", messages: [message] }));
  for (const entry of [null, [], {}, { info: null, parts: [] }, { ...message, parts: [null] }, { ...message, parts: ["text"] }, { ...message, info: { id: "m", role: "other" } }]) {
    assert.throws(() => assertContextUsageRequest({ sessionId: "s", messages: [entry] }), /Invalid context usage request/);
  }
});


test("压缩后纯文本和目录附件只统计转换正文，图片与 PDF 保留原投影", () => {
  const document = "附件中的有效正文";
  const plain = { type: "file", mime: "text/plain", url: "data:text/plain;base64," + Buffer.from(document).toString("base64") };
  const directory = { type: "file", mime: "application/x-directory", url: "file:///workspace/materials" };
  const image = { type: "file", mime: "image/png", url: "data:image/png;base64,aW1hZ2U=" };
  const pdf = { type: "file", mime: "application/pdf", url: "data:application/pdf;base64,cGRm" };
  const messages = [{ info: { id: "u", role: "user" }, parts: [{ type: "text", text: document }, { type: "text", text: "目录已转换为文件列表" }, plain, directory, image, pdf] }];
  const original = structuredClone(messages);
  const expected = [{ role: "user", content: [
    { type: "text", text: document }, { type: "text", text: "目录已转换为文件列表" },
    { type: "file", mimeType: image.mime, url: image.url }, { type: "file", mimeType: pdf.mime, url: pdf.url },
  ] }];
  assert.deepEqual(projectContextMessages(messages), expected);
  const changedAddresses = structuredClone(messages);
  changedAddresses[0].parts[2].url += "X".repeat(100000);
  changedAddresses[0].parts[3].url += "/" + "directory".repeat(1000);
  assert.deepEqual(projectContextMessages(changedAddresses), expected);
  assert.deepEqual(messages, original);
});

test("附件重估修正会淘汰旧高估缓存，更新分类并在重启后保持读数", () => {
  const store = persistenceFixture();
  setContextUsagePersistence(store);
  const summary = assistant("02", { input: 90000, output: 1000 }, { summary: true, parentID: "01" });
  const document = "压缩后保留的附件正文".repeat(10);
  const url = "data:text/plain;base64," + Buffer.from(document).toString("base64");
  const user = { info: { id: "03", role: "user" }, parts: [{ type: "text", text: document }, { type: "file", mime: "text/plain", url }] };
  const messages = [{ info: { id: "01", role: "user" }, parts: [{ type: "compaction", auto: true }] }, summary, user];
  const before = structuredClone(messages);
  recordContextRequest({ sessionId: "s", messageId: "03", agent: "mobilework", modelId: model.modelId, providerId: model.id, payload: { messages: [{ role: "system", content: "系统说明" }] }, startedAt: 1 });
  recordPromptCalibration(model.modelId, 6000, 2000);
  const oldProjection = [
    { role: "assistant", content: [{ type: "text", text: "回答" }] },
    { role: "user", content: [{ type: "text", text: document }, { type: "file", mimeType: "text/plain", url }] },
  ];
  const oldFingerprint = createHash("sha256").update(JSON.stringify({ info: summary.info, automaticCompaction: false, projection: oldProjection })).digest("hex");
  store.saveSnapshot("s", { fingerprint: oldFingerprint, usage: { used: 999999, capacity: 204800, source: "compaction", messageId: "02", breakdown: [{ source: "messages", chars: 1, percent: 100 }] } });
  const usage = readContextUsage({ sessionId: "s", messages, models: [model] });
  assert.equal(usage.source, "compaction");
  assert.ok(usage.used > 0 && usage.used < 1000);
  assert.equal(usage.breakdown.find(item => item.source === "messages").chars, JSON.stringify({ role: "assistant", content: [{ type: "text", text: "回答" }] }).length + JSON.stringify({ role: "user", content: [{ type: "text", text: document }] }).length);
  assert.notEqual(store.read("s").snapshot.fingerprint, oldFingerprint);
  assert.deepEqual(messages, before);
  setContextUsagePersistence(store);
  clearPromptCalibration();
  assert.deepEqual(readContextUsage({ sessionId: "s", messages, models: [model] }), usage);
});
