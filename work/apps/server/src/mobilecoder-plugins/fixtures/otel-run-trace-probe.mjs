/**
 * 测试夹具（由 mobilework-otel-session-trace.test.ts 启动）：用真实 wrapper、patched
 * 插件和 OTLP 接收端模拟多目录、双路投递与主进程镜像，覆盖两会话三轮及子任务。
 *
 * 为什么用子进程：插件 init 会注册全局 OTel Provider/传播器并起定时器，直接在被测
 * 进程内跑会污染其它用例；子进程跑完即退出，隔离干净。
 */
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createOpenworkOtelPlugin } from "../otel-core.ts";
import { initModelTraceRegistry, recordModelTrace } from "../../../../desktop/electron/mobilework/model-trace-registry.mjs";
import { ENGINE_SESSION_WORKERS_ENV } from "@openwork/mobilework-paths/constants";
import { createMobileCoderClient } from "../../../../../vendor/mobile-coder-runtime/node_modules/@mobile-coder/sdk/dist/v2/index.js";

const received = [];
let finishExport;
const exported = new Promise(resolve => { finishExport = resolve; });
const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    if (req.url.includes("/v1/traces")) {
      const body = JSON.parse(raw);
      received.push(body);
      if (body.resourceSpans?.some(resource => resource.scopeSpans?.some(scope => scope.spans?.some(span =>
        span.name === "mobile_work.session" && span.attributes?.some(attr =>
          attr.key === "session.id" && attr.value?.stringValue === "ses_b"))))) finishExport();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const registryDir = mkdtempSync(path.join(tmpdir(), "otel-run-trace-"));
process.env.MW_MODEL_TRACE_REGISTRY = path.join(registryDir, "model-trace-registry.ndjson");
initModelTraceRegistry(process.env.MW_MODEL_TRACE_REGISTRY);

Object.assign(process.env, {
  OPENCODE_ENABLE_TELEMETRY: "1",
  OPENCODE_OTLP_ENDPOINT: endpoint,
  OPENCODE_OTLP_PROTOCOL: "http/json",
  OPENCODE_OTLP_LOGS_INTERVAL: "300",
  OPENCODE_METRIC_PREFIX: "mobile_work.",
  OPENCODE_RESOURCE_ATTRIBUTES:
    "service.name=mobilework,service.version=probe,deployment.environment=uat,user.name=tester",
});

process.env.MW_OTEL_PLUGIN_ENDPOINT = endpoint;
process.env[ENGINE_SESSION_WORKERS_ENV] = "1";
const plugin = createOpenworkOtelPlugin({ readUsername: () => "tester", argv: ["bun", "__session-worker"] });
const mirrorPlugin = createOpenworkOtelPlugin({ readUsername: () => "tester", argv: ["bun", "serve"] });
const directories = ["/probe/task-a", "/probe/task-b", "/probe/idle"];
const sessionInfo = new Map();
// 使用当前引擎的真实 SDK 组装请求，防止测试桩掩盖 v1/v2 参数契约差异。
const sdk = createMobileCoderClient({
  baseUrl: "http://probe.local",
  fetch: async request => {
    const id = new URL(request.url).pathname.split("/").at(-1);
    const info = sessionInfo.get(id);
    return Response.json(info ?? { error: "session not found" }, { status: info ? 200 : 404 });
  },
});
const instances = await Promise.all(directories.map(directory => plugin({
  project: { id: "probe" }, client: {
    app: { log: async () => undefined },
    session: sdk.session,
  }, directory, worktree: directory,
})));
const mirrors = await Promise.all(directories.map(directory => mirrorPlugin({ directory })));
let owner = 0;
let publicationID = 0;
const delayedMessages = process.env.MW_TEST_DELAYED_MESSAGES === "1";
const toolMode = process.env.MW_TEST_TOOLS ?? "normal";
const toolsFor = () => {
  if (toolMode === "empty") return [];
  // 混入空串与非字符串项，验证插件侧的 trim 与过滤口径。
  if (toolMode === "dirty") return ["bash", " read ", "", 42, "task"];
  // 超过 100 个，验证插件侧截断。
  if (toolMode === "many") return Array.from({ length: 101 }, (_, index) => `t${index}`);
  return ["bash", "read", "task"];
};

// 复现引擎：来源实例收到本地投递，全局广播再投递给所有工作目录实例。
const event = async (type, properties) => {
  const input = { event: { type, properties }, publication: {
    id: `publication-${++publicationID}`, source: { kind: "instance", directory: directories[owner] },
  } };
  await Promise.all([instances[owner].event(input), ...instances.map(hooks => hooks.event(input))]);
  // Worker 转发到主进程后会获得新的发布 ID，不能只靠发布去重避免跨进程重复。
  await Promise.all(mirrors.map(hooks => hooks.event?.({
    ...input, publication: { ...input.publication, id: `mirror-${publicationID}` },
  })));
};
const agentID = sessionID => sessionID === "ses_child" ? "session-memory" : "build";
const userInfo = (sessionID, id, at) => ({
  role: "user", id, sessionID, agent: agentID(sessionID), time: { created: at },
  model: { providerID: "moma", modelID: "m" },
});
const assistantInfo = (sessionID, id, parentID, at) => ({
  role: "assistant", id, parentID, sessionID, modelID: "m", providerID: "moma", mode: agentID(sessionID),
  time: { created: at + 1, completed: at + 100 },
  tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
  cost: 0, finish: "stop",
});

async function runTurn(sessionID, userID, assistantID, at, parentID) {
  const info = { id: sessionID, parentID, time: { created: at - 10 } };
  sessionInfo.set(sessionID, info);
  if (!parentID) await event("session.created", { info });
  if (parentID) {
    // fork 会复制历史消息；创建通知可能排在执行钩子后到达。
    await event("message.updated", { info: userInfo(sessionID, "copied-user", at - 500), source: "fork" });
    await event("message.updated", {
      info: assistantInfo(sessionID, "copied-assistant", "copied-user", at - 500), source: "fork",
    });
    // 实机中用户消息事件还可能先于 chat.message 和创建通知进入插件。
    if (!delayedMessages) await event("message.updated", { info: userInfo(sessionID, userID, at) });
  }
  await instances[owner]["chat.message"](
    { sessionID, messageID: parentID ? undefined : userID, agent: agentID(sessionID), model: { providerID: "moma", modelID: "m" } },
    { message: userInfo(sessionID, userID, at), parts: [{ type: "text", text: `prompt ${userID}` }] },
  );
  if (parentID) await event("session.created", { info });
  const assistant = { ...assistantInfo(sessionID, assistantID, userID, at), time: { created: at + 1 } };
  const deliverMessages = async () => {
    await event("message.updated", { info: userInfo(sessionID, userID, at) });
    await event("message.updated", { info: assistant });
  };
  if (!delayedMessages) await deliverMessages();
  // 旧引擎传字符串，当前 SDK 传 Agent.Info；两者都必须由真实插件注入 LLM 上下文。
  const output = { headers: {} };
  const request = {
    sessionID, message: userInfo(sessionID, userID, at),
    ...(delayedMessages ? { assistant } : {}),
    agent: userID === "msg_a1" ? agentID(sessionID) : { id: agentID(sessionID), mode: parentID ? "subagent" : "primary" },
    model: { id: "m", providerID: "moma" }, provider: { id: "moma" },
    // 引擎在 chat.headers 里只透出工具名；参数体积过大不能进 trace。
    tools: toolsFor(),
  };
  await instances[owner]["chat.headers"](request, output);
  assert.match(output.headers.traceparent ?? "", /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  assert.equal(output.headers["x-msg-id"], userID);
  if (delayedMessages) {
    // 请求重试及迟到消息事件必须复用同一 assistant 的 span；无需定时等待事件。
    const retry = { headers: {} };
    await instances[owner]["chat.headers"](request, retry);
    assert.equal(retry.headers.traceparent, output.headers.traceparent);
    await deliverMessages();
    const afterDelivery = { headers: {} };
    await instances[owner]["chat.headers"](request, afterDelivery);
    assert.equal(afterDelivery.headers.traceparent, output.headers.traceparent);
  }
  const [, traceId, spanId] = output.headers.traceparent.split("-");
  // 模拟代理收尾：使用真实 registry 写者，验证精确关联后六字段最终进入 OTLP。
  assert.equal(recordModelTrace({
    sessionId: sessionID, msgId: userID, traceId, spanId,
    modelCallId: `mcall_${assistantID}`, xTraceId: `upstream_${assistantID}`, apiTraceId: `api_${assistantID}`,
    responseModel: "response-model", responseProvider: "response-provider", reason: "completed",
  }), true);
  // 引擎的 part.text 是累计快照；终帧还会再次发相同正文，不能逐次追加。
  for (const [id, text] of [["p1", "第"], ["p1", "第1轮主"], ["p1", "第1轮主智能体链路测试完成"],
    ["p2", "\n哈"], ["p2", "\n哈哈"], ["p1", "第1轮主智能体链路测试完成"], ["p2", "\n哈哈"]]) {
    await event("message.part.updated", { part: { id, text, type: "text", sessionID, messageID: assistantID } });
  }
  await event("message.updated", { info: assistantInfo(sessionID, assistantID, userID, at) });
  if (userID === "msg_a1") await runTurn("ses_child", "msg_child", "asst_child", at + 200, sessionID);
  await event("session.idle", { sessionID });
}

await runTurn("ses_a", "msg_a1", "asst_a1", 10_000);
await runTurn("ses_a", "msg_a2", "asst_a2", 20_000);
owner = 1;
await runTurn("ses_b", "msg_b1", "asst_b1", 30_000);
const timeout = setTimeout(() => { throw new Error("OTLP 导出未完成"); }, 15_000);
await exported;
clearTimeout(timeout);

const spans = received.flatMap((body) =>
  (body?.resourceSpans ?? []).flatMap((resourceSpans) =>
    (resourceSpans?.scopeSpans ?? []).flatMap((scopeSpans) => scopeSpans?.spans ?? []),
  ),
);
const attribute = (attributes, key) => {
  const value = (attributes ?? []).find((entry) => entry.key === key)?.value ?? {};
  // llm.tool_list 是 OTLP 原生字符串数组（arrayValue），其余字段仍是标量。
  if (Array.isArray(value.arrayValue?.values)) {
    return value.arrayValue.values.map((item) => item.stringValue);
  }
  return value.stringValue ?? value.intValue ?? value.boolValue ?? value.doubleValue;
};
process.stdout.write(`${JSON.stringify({
  spans: spans.map((span) => ({
    name: span.name,
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    sessionID: attribute(span.attributes, "session.id"),
    input: attribute(span.attributes, "input.value"),
    inputMessages: attribute(span.attributes, "llm.input_messages"),
    toolList: attribute(span.attributes, "llm.tool_list"),
    output: attribute(span.attributes, "output.value"),
    outputMessages: attribute(span.attributes, "llm.output_messages"),
    totalTokens: Number(attribute(span.attributes, "session.total_tokens")),
    totalMessages: Number(attribute(span.attributes, "session.total_messages")),
    modelTrace: Object.fromEntries([
      "input.x_model_call_id", "input.x_msg_id", "llm.moma.model", "llm.moma.provider_id",
      "llm.moma.x_trace_id", "llm.moma.api_trace_id",
    ].map(key => [key, attribute(span.attributes, key)])),
  })),
})}\n`);
server.close();
rmSync(registryDir, { recursive: true, force: true });
process.exit(0);
