import { beforeAll, describe, expect, test } from "bun:test";

// 防回归：引擎 A 线 OTel 日志必须带所属 span 的 trace_id / span_id（Loki ↔ Tempo 互跳靠它）。
// 上游插件 emitLog 不传 context、span 又从不设为活动 span，日志的 traceId/spanId 一直是空的；
// patch 让各处理器把所属 span 的上下文交给 emitLog，并把同一对 id 补进插件文本日志的 extra。
// 这里直接打真实 patched npm 包：用假 ctx（假 tracer + TestContext）驱动真实处理器，断言每条日志挂对了 span。
import {
  __mwCreateTraceLogEmitter,
  __mwTraceLogFields,
  __mwTraceLogHandlers,
} from "@devtheops/opencode-plugin-otel";

const handlers = __mwTraceLogHandlers;

class TestContext {
  private readonly values: Map<symbol, unknown>;

  constructor(values = new Map<symbol, unknown>()) {
    this.values = values;
  }

  getValue(key: symbol): unknown {
    return this.values.get(key);
  }

  setValue(key: symbol, value: unknown): TestContext {
    const next = new Map(this.values);
    next.set(key, value);
    return new TestContext(next);
  }

  deleteValue(key: symbol): TestContext {
    const next = new Map(this.values);
    next.delete(key);
    return new TestContext(next);
  }
}

const ROOT = new TestContext();

type FakeSpan = { name: string; traceId: string; spanId: string; ended: boolean; attributes: Record<string, unknown> };

function createHarness() {
  let seq = 0;
  const spans: FakeSpan[] = [];
  const records: Array<{ record: Record<string, unknown>; traceContext: unknown }> = [];
  const textLogs: Array<{ message: string; extra: Record<string, unknown> }> = [];
  const tracer = {
    startSpan(name: string) {
      seq += 1;
      const info: FakeSpan = {
        name,
        traceId: seq.toString(16).padStart(32, "a"),
        spanId: seq.toString(16).padStart(16, "b"),
        ended: false,
        attributes: {},
      };
      spans.push(info);
      return {
        spanContext: () => ({ traceId: info.traceId, spanId: info.spanId, traceFlags: 1 }),
        setAttributes(attributes: Record<string, unknown>) { Object.assign(info.attributes, attributes); },
        setAttribute() {},
        setStatus() {},
        end() {
          info.ended = true;
        },
      };
    },
  };
  const instruments = new Proxy({}, { get: () => new Proxy({}, { get: () => () => {} }) });
  const ctx = {
    log: async (_level: string, message: string, extra: Record<string, unknown> = {}) => {
      textLogs.push({ message, extra });
    },
    emitLog: (record: Record<string, unknown>, traceContext?: unknown) => {
      records.push({ record, traceContext });
    },
    instruments,
    commonAttrs: {},
    pendingToolSpans: new Map(),
    pendingPermissions: new Map(),
    sessionTotals: new Map(),
    sessionDiffTotals: new Map(),
    disabledMetrics: { has: () => false },
    disabledTraces: new Set(),
    tracer,
    tracePrefix: "mobile_work.",
    rootContext: () => ROOT,
    runSpans: new Map(),
    runSpanContexts: new Map(),
    activeRuns: new Map(),
    assistantRuns: new Map(),
    pendingRuns: new Map(),
    runInputs: new Map(),
    sessionSpans: new Map(),
    sessionSpanContexts: new Map(),
    messageSpans: new Map(),
    messageOutputs: new Map<string, Map<string, string>>(),
    llmRequestContexts: new Map(),
    tracePropagationProviders: new Set(),
    tasks: new Map(),
    sessionTasks: new Map(),
    sessionParents: new Map(),
  };
  const spanNamed = (name: string): FakeSpan => {
    const found = spans.find((span) => span.name === name);
    if (!found) throw new Error(`no span ${name}`);
    return found;
  };
  const logFor = (body: string) => {
    const found = records.find((entry) => entry.record.body === body);
    if (!found) throw new Error(`no log ${body}`);
    return __mwTraceLogFields(found.traceContext);
  };
  const textLogFor = (message: string): Record<string, unknown> => {
    const found = textLogs.find((entry) => entry.message === message);
    if (!found) throw new Error(`no text log ${message}`);
    return found.extra;
  };
  const spansNamed = (name: string): FakeSpan[] => spans.filter((span) => span.name === name);
  return { ctx, spanNamed, spansNamed, logFor, textLogFor };
}

const ids = (span: FakeSpan) => ({ trace_id: span.traceId, span_id: span.spanId });

function textEvent(id: string, text: string, messageID = "msg_a1") {
  return { properties: { part: { id, text, type: "text", sessionID: "ses_1", messageID } } };
}

describe("引擎 OTel 输出使用文本片段的最新快照", () => {
  test("累计快照和重复终帧只保留最新内容，真实重复文字不丢失", async () => {
    const h = createHarness();
    h.ctx.messageSpans.set("ses_1:msg_a1", h.ctx.tracer.startSpan("mobile_work.llm"));
    for (const text of ["第", "第", "第1轮主", "第1轮主智能体链路测试完成哈哈", "第1轮主智能体链路测试完成哈哈"]) {
      const event = textEvent("part_1", text);
      await handlers.handleMessagePartUpdated({ properties: {
        ...event.properties, delta: "不应再次追加的增量",
      } }, h.ctx);
    }
    await handlers.handleMessageUpdated(assistantEvent(), h.ctx);
    const attrs = h.spanNamed("mobile_work.llm").attributes;
    expect(attrs["output.value"]).toBe("第1轮主智能体链路测试完成哈哈");
    expect(attrs["llm.output_messages"]).toBe(JSON.stringify([
      { role: "assistant", content: "第1轮主智能体链路测试完成哈哈" },
    ]));
    expect(h.ctx.messageOutputs.size).toBe(0);
  });

  test("多段文本按首次出现顺序组合，后续覆盖、缩短和清空只作用于对应片段", async () => {
    const h = createHarness();
    h.ctx.messageSpans.set("ses_1:msg_a1", h.ctx.tracer.startSpan("mobile_work.llm"));
    for (const [id, text] of [["part_1", "第一段待修正"], ["part_2", "\n第二段"],
      ["part_1", "第一段"], ["part_3", "待删除"], ["part_3", ""], ["part_2", "\n第二段"]]) {
      await handlers.handleMessagePartUpdated(textEvent(id, text), h.ctx);
    }
    await handlers.handleMessagePartUpdated({ properties: { part: {
      id: "part_reasoning", type: "reasoning", text: "思考不属于正文", sessionID: "ses_1", messageID: "msg_a1",
    } } }, h.ctx);
    await handlers.handleMessageUpdated(assistantEvent(), h.ctx);
    expect(h.spanNamed("mobile_work.llm").attributes["output.value"]).toBe("第一段\n第二段");
  });

  test("没有活跃模型 span 的用户文本、已完成消息迟到片段和关闭追踪时不缓存正文", async () => {
    const h = createHarness();
    await handlers.handleMessagePartUpdated(textEvent("user_part", "用户输入", "msg_u1"), h.ctx);
    expect(h.ctx.messageOutputs.size).toBe(0);
    h.ctx.messageSpans.set("ses_1:msg_a1", h.ctx.tracer.startSpan("mobile_work.llm"));
    await handlers.handleMessagePartUpdated(textEvent("part_1", "最终回复"), h.ctx);
    await handlers.handleMessageUpdated(assistantEvent(), h.ctx);
    await handlers.handleMessagePartUpdated(textEvent("part_1", "迟到的最终回复"), h.ctx);
    expect(h.ctx.messageOutputs.size).toBe(0);
    expect(h.spanNamed("mobile_work.llm").attributes["output.value"]).toBe("最终回复");
  });

  test("不同消息隔离缓存，会话结束清理尚未完成的片段", async () => {
    const h = createHarness();
    h.ctx.messageSpans.set("ses_1:msg_a1", h.ctx.tracer.startSpan("mobile_work.llm"));
    h.ctx.messageSpans.set("ses_1:msg_a2", h.ctx.tracer.startSpan("other.llm"));
    await handlers.handleMessagePartUpdated(textEvent("same_part_id", "消息一"), h.ctx);
    await handlers.handleMessagePartUpdated(textEvent("same_part_id", "消息二", "msg_a2"), h.ctx);
    await handlers.handleMessageUpdated(assistantEvent(), h.ctx);
    expect(h.spanNamed("mobile_work.llm").attributes["output.value"]).toBe("消息一");
    expect(h.ctx.messageOutputs.get("ses_1:msg_a2")?.get("same_part_id")).toBe("消息二");
    await handlers.handleSessionIdle({ properties: { sessionID: "ses_1" } }, h.ctx);
    expect(h.ctx.messageOutputs.size).toBe(0);
  });
});

function assistantEvent(overrides: Record<string, unknown> = {}) {
  return {
    properties: {
      info: {
        role: "assistant",
        id: "msg_a1",
        parentID: "msg_u1",
        sessionID: "ses_1",
        modelID: "m",
        providerID: "moma",
        time: { created: 1_000, completed: 2_000 },
        tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0,
        finish: "stop",
        ...overrides,
      },
    },
  };
}

function toolEvent(status: "running" | "completed") {
  return {
    properties: {
      part: {
        type: "tool",
        sessionID: "ses_1",
        callID: "call_1",
        messageID: "msg_a1",
        tool: "bash",
        state:
          status === "running"
            ? { status, input: {}, time: { start: 1_100 } }
            : { status, input: {}, output: "ok", time: { start: 1_100, end: 1_200 } },
      },
    },
  };
}

function subtaskEvent() {
  return {
    properties: {
      part: {
        type: "subtask",
        sessionID: "ses_1",
        agent: "worker",
        description: "拆分任务",
        prompt: "做子任务",
      },
    },
  };
}

beforeAll(() => {
  // 本用例不消费 moma registry，避免宿主环境变量影响结果。
  delete process.env.MW_MODEL_TRACE_REGISTRY;
});

describe("引擎 OTel 日志带上 trace_id / span_id", () => {
  test("emitLog 把上下文作为日志记录的 context；没上下文时原样；日志关闭时不发", () => {
    const emitted: Array<Record<string, unknown>> = [];
    const logger = { emit: (record: Record<string, unknown>) => emitted.push(record) };
    const traceContext = ROOT.setValue(Symbol("k"), 1);
    __mwCreateTraceLogEmitter(logger, true)({ body: "a" }, traceContext);
    __mwCreateTraceLogEmitter(logger, true)({ body: "b" });
    __mwCreateTraceLogEmitter(logger, false)({ body: "c" }, traceContext);
    expect(emitted).toEqual([{ body: "a", context: traceContext }, { body: "b" }]);
  });

  test("没有有效 span 的上下文取不出 id", () => {
    expect(__mwTraceLogFields(undefined)).toEqual({});
    expect(__mwTraceLogFields(ROOT)).toEqual({});
  });

  test("api_request / api_error 挂这次模型调用的 llm span，文本日志同样带 id", async () => {
    for (const withError of [false, true]) {
      const h = createHarness();
      handlers.handleRunStarted("msg_u1", "ses_1", "build", "hi", "moma/m", 900, h.ctx);
      const llm = h.ctx.tracer.startSpan("mobile_work.llm");
      h.ctx.messageSpans.set("ses_1:msg_a1", llm);
      await handlers.handleMessageUpdated(
        assistantEvent(withError ? { error: { name: "APIError", data: { message: "boom" } } } : {}),
        h.ctx,
      );
      const body = withError ? "api_error" : "api_request";
      expect(h.logFor(body)).toEqual(ids(h.spanNamed("mobile_work.llm")));
      expect(h.textLogFor(`otel: ${body}`)).toMatchObject(ids(h.spanNamed("mobile_work.llm")));
    }
  });

  test("llm span 缺失时 api_request 退到这一轮（run）的 span", async () => {
    const h = createHarness();
    handlers.handleRunStarted("msg_u1", "ses_1", "build", "hi", "moma/m", 900, h.ctx);
    await handlers.handleMessageUpdated(assistantEvent(), h.ctx);
    expect(h.logFor("api_request")).toEqual(ids(h.spanNamed("mobile_work.session")));
  });

  test("tool_result 挂工具 span", async () => {
    const h = createHarness();
    handlers.handleRunStarted("msg_u1", "ses_1", "build", "hi", "moma/m", 900, h.ctx);
    await handlers.handleMessagePartUpdated(toolEvent("running"), h.ctx);
    await handlers.handleMessagePartUpdated(toolEvent("completed"), h.ctx);
    expect(h.logFor("tool_result")).toEqual(ids(h.spanNamed("mobile_work.tool.bash")));
    expect(h.textLogFor("otel: tool_result")).toMatchObject(ids(h.spanNamed("mobile_work.tool.bash")));
  });

  test("session.idle / session.error 挂这一轮 span（在 span 结束、登记清掉之前取）", async () => {
    for (const kind of ["idle", "error"] as const) {
      const h = createHarness();
      handlers.handleRunStarted("msg_u1", "ses_1", "build", "hi", "moma/m", 900, h.ctx);
      const run = h.spanNamed("mobile_work.session");
      if (kind === "idle") handlers.handleSessionIdle({ properties: { sessionID: "ses_1" } }, h.ctx);
      else {
        handlers.handleSessionError(
          { properties: { sessionID: "ses_1", error: { name: "UnknownError", data: { message: "x" } } } },
          h.ctx,
        );
      }
      expect(run.ended).toBe(true);
      expect(h.logFor(`session.${kind}`)).toEqual(ids(run));
      expect(h.textLogFor(`otel: session.${kind}`)).toMatchObject(ids(run));
    }
  });

  test("user_prompt 挂这一轮 span；消息 id 还没到时不挂（不误挂上一轮）", () => {
    const h = createHarness();
    handlers.handleRunStarted("msg_u1", "ses_1", "build", "hi", "moma/m", 900, h.ctx);
    const run = h.spanNamed("mobile_work.session");
    expect(__mwTraceLogFields(handlers.userPromptTraceContext("ses_1", "msg_u1", h.ctx))).toEqual(ids(run));
    expect(handlers.userPromptTraceContext("ses_1", undefined, h.ctx)).toBeUndefined();
  });

  test("子会话 session.created 挂子会话 span；根会话建立时尚无 trace（为空）", async () => {
    const h = createHarness();
    handlers.handleRunStarted("msg_u1", "ses_parent", "build", "hi", "moma/m", 900, h.ctx);
    await handlers.handleSessionCreated(
      { properties: { info: { id: "ses_child", parentID: "ses_parent", time: { created: 1_000 } } } },
      h.ctx,
    );
    // 第一个 mobile_work.session 是父会话这一轮，子会话 span 是后开的那个。
    const child = h.spansNamed("mobile_work.session")[1];
    expect(child).toBeDefined();
    if (child) expect(h.logFor("session.created")).toEqual(ids(child));

    const bare = createHarness();
    await handlers.handleSessionCreated(
      { properties: { info: { id: "ses_root", time: { created: 1_000 } } } },
      bare.ctx,
    );
    expect(bare.logFor("session.created")).toEqual({});
  });

  test("同一 runID 的迟到补投（session.idle 之后）不会新建 run span / 第二条 trace", () => {
    const h = createHarness();
    handlers.handleRunStarted("msg_u1", "ses_1", "build", "hi", "moma/m", 900, h.ctx);
    const run = h.spanNamed("mobile_work.session");
    handlers.handleSessionIdle({ properties: { sessionID: "ses_1" } }, h.ctx);
    // 引擎会在 idle 之后补投同一条用户消息的 message.updated：不能再建 root run span。
    handlers.handleRunStarted("msg_u1", "ses_1", "build", "hi", "moma/m", 901, h.ctx);
    expect(run.ended).toBe(true);
    expect(h.spansNamed("mobile_work.session")).toHaveLength(1);
    expect(h.ctx.activeRuns.has("ses_1")).toBe(false);
    // 任务记录保留：迟到事件之后的 span 仍能解析回原 trace。
    expect(h.ctx.tasks.has("msg_u1")).toBe(true);
    expect(h.ctx.sessionTasks.get("ses_1")).toBe("msg_u1");
  });

  test("子会话（subagent）不单独建 run span，不会再起一条同链路 trace", async () => {
    const h = createHarness();
    handlers.handleRunStarted("msg_u1", "ses_parent", "build", "hi", "moma/m", 900, h.ctx);
    await handlers.handleSessionCreated(
      { properties: { info: { id: "ses_child", parentID: "ses_parent", time: { created: 1_000 } } } },
      h.ctx,
    );
    handlers.handleRunStarted("msg_c1", "ses_child", "build", "child", "moma/m", 1_001, h.ctx);
    // 父 run span + 子会话 session span；没有第三条（子会话自己的 run span）。
    expect(h.spansNamed("mobile_work.session")).toHaveLength(2);
    // 子会话的 run 记成父任务别名，sessionTasks 也指向父任务。
    expect(h.ctx.tasks.get("msg_c1")).toBe(h.ctx.tasks.get("msg_u1"));
    expect(h.ctx.sessionTasks.get("ses_child")).toBe("msg_c1");
  });

  test("subtask_invoked / tool_decision / commit 挂所属这一轮的 span", async () => {
    const h = createHarness();
    handlers.handleRunStarted("msg_u1", "ses_1", "build", "hi", "moma/m", 900, h.ctx);
    const run = h.spanNamed("mobile_work.session");

    await handlers.handleMessagePartUpdated(subtaskEvent(), h.ctx);
    expect(h.logFor("subtask_invoked")).toEqual(ids(run));

    h.ctx.pendingPermissions.set("perm1", { type: "bash", title: "bash", sessionID: "ses_1" });
    handlers.handlePermissionReplied({ properties: { permissionID: "perm1", sessionID: "ses_1", response: "allow" } }, h.ctx);
    expect(h.logFor("tool_decision")).toEqual(ids(run));

    handlers.handleCommandExecuted(
      { properties: { name: "bash", arguments: "git commit -m msg", sessionID: "ses_1" } },
      h.ctx,
    );
    expect(h.logFor("commit")).toEqual(ids(run));
  });
});
