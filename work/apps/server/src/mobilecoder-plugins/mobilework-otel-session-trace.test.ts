import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// 防回归：引擎每个 run 各自一条 trace（同一会话的不同任务不共用 trace id）。
// 真实 wrapper、patched 插件和 OTLP 接收端在子进程里模拟双路广播及主进程镜像；
// 同一会话两轮、另一会话一轮和子任务不多建链、不重复计数，并保持父子归属。
const fixture = fileURLToPath(new URL("./fixtures/otel-run-trace-probe.mjs", import.meta.url));

type ProbeSpan = {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  sessionID?: string;
  input?: string;
  inputMessages?: string;
  toolList?: string[];
  output?: string;
  outputMessages?: string;
  totalTokens?: number;
  totalMessages?: number;
  modelTrace: Record<string, string>;
};

function runProbe(delayedMessages: boolean, toolMode = "normal"): ProbeSpan[] {
  const result = spawnSync(process.execPath, [fixture], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      MOBILEWORK_DEV_MODE: "0",
      MW_TEST_DELAYED_MESSAGES: delayedMessages ? "1" : "0",
      MW_TEST_TOOLS: toolMode,
    },
  });
  if (result.status !== 0) {
    throw new Error(`probe failed (status=${String(result.status)}): ${String(result.stderr ?? "")}`);
  }
  const lines = String(result.stdout ?? "").trim().split("\n");
  const parsed = JSON.parse(lines[lines.length - 1] ?? "{}") as { spans?: ProbeSpan[] };
  return parsed.spans ?? [];
}

describe("引擎 run 的 trace 粒度", () => {
  test.each([false, true])("消息晚于请求=%s：三轮各一条 trace，记忆首调用六字段完整且重试不重复建 span", (delayedMessages) => {
    const spans = runProbe(delayedMessages);
    const sessionSpans = spans.filter((span) => span.name === "mobile_work.session" && span.sessionID !== "ses_child");
    const llmSpans = spans.filter((span) => span.name === "mobile_work.llm");
    expect(sessionSpans).toHaveLength(3);
    expect(llmSpans).toHaveLength(4);
    // 引擎只透出工具名；OTLP 原生字符串数组，当前 SDK 与旧版事件路径的 llm span 都要带上本轮工具清单。
    for (const span of llmSpans) {
      expect(span.toolList).toEqual(["bash", "read", "task"]);
    }
    for (const [sessionID, userID, assistantID] of [
      ["ses_a", "msg_a1", "asst_a1"], ["ses_a", "msg_a2", "asst_a2"],
      ["ses_b", "msg_b1", "asst_b1"], ["ses_child", "msg_child", "asst_child"],
    ]) {
      const span = llmSpans.find(span => span.sessionID === sessionID && span.input === `prompt ${userID}`);
      expect(span?.modelTrace).toEqual({
        "input.x_model_call_id": `mcall_${assistantID}`, "input.x_msg_id": userID,
        "llm.moma.model": "response-model", "llm.moma.provider_id": "response-provider",
        "llm.moma.x_trace_id": `upstream_${assistantID}`, "llm.moma.api_trace_id": `api_${assistantID}`,
      });
    }
    const childSpans = spans.filter((span) => span.name === "mobile_work.session" && span.sessionID === "ses_child");
    expect(childSpans).toHaveLength(1);
    const child = childSpans[0];
    expect(child?.totalTokens).toBe(3);
    expect(child?.totalMessages).toBe(1);
    expect(sessionSpans.some(span => span.traceId === child?.traceId && span.spanId === child.parentSpanId)).toBe(true);
    const childLlm = llmSpans.find(span => span.sessionID === "ses_child");
    for (const span of [child, childLlm]) {
      expect(span?.input).toBe("prompt msg_child");
      expect(span?.inputMessages).toBe(JSON.stringify([{ role: "user", content: "prompt msg_child" }]));
    }

    const sessionSpansOfA = sessionSpans.filter((span) => span.sessionID === "ses_a");
    expect(sessionSpansOfA).toHaveLength(2);
    expect(sessionSpansOfA[0]?.traceId).not.toBe(sessionSpansOfA[1]?.traceId);

    const sessionSpanOfB = sessionSpans.find((span) => span.sessionID === "ses_b");
    expect(sessionSpanOfB).toBeDefined();
    for (const span of sessionSpansOfA) {
      expect(span.traceId).not.toBe(sessionSpanOfB?.traceId);
    }

    // 每轮的 llm span 与同轮 session span 同 trace，且父级是这一轮的 session span。
    for (const sessionSpan of sessionSpans) {
      expect(sessionSpan.totalTokens).toBe(3);
      expect(sessionSpan.totalMessages).toBe(1);
      const llmSpan = llmSpans.find(
        (span) => span.traceId === sessionSpan.traceId && span.parentSpanId === sessionSpan.spanId,
      );
      expect(llmSpan).toBeDefined();
      expect(llmSpan?.input).toBe(sessionSpan.input);
      expect(llmSpan?.inputMessages).toBe(sessionSpan.inputMessages);
      expect(llmSpan?.output).toBe("第1轮主智能体链路测试完成\n哈哈");
      expect(llmSpan?.outputMessages).toBe(JSON.stringify([
        { role: "assistant", content: "第1轮主智能体链路测试完成\n哈哈" },
      ]));
    }
    expect(new Set(spans.map(span => span.traceId)).size).toBe(3);
  }, 20_000);

  // 清洗口径与 model-proxy/registry 一致：trim、丢弃空串、截断到前 100 个。
  test.each<[string, string[]]>([
    ["dirty", ["bash", "read", "task"]],
    ["many", Array.from({ length: 100 }, (_, index) => `t${index}`)],
  ])("工具名清洗（%s）：trim、过滤空串并截断到 100 个", (toolMode, expected) => {
    const llmSpans = runProbe(false, toolMode).filter((span) => span.name === "mobile_work.llm");
    expect(llmSpans).toHaveLength(4);
    for (const span of llmSpans) {
      expect(span.toolList).toEqual(expected);
    }
  }, 20_000);

  // 空列表不写 llm.tool_list，避免 trace 里出现空属性。
  test("工具为空时不写 llm.tool_list", () => {
    const llmSpans = runProbe(false, "empty").filter((span) => span.name === "mobile_work.llm");
    expect(llmSpans).toHaveLength(4);
    for (const span of llmSpans) {
      expect(span.toolList).toBeUndefined();
    }
  }, 20_000);
});
