import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  awaitMemorySummary,
  buildIncrementalUserTranscript,
  buildMemorySessionCreateInput,
  isHiddenMemorySession,
  resolveMemorySummaryResult,
  type MemoryGenerationClient,
} from "../src/react-app/domains/settings/mobilework/lib/conversation-memory";
import { runIncrementalMemoryUpdate } from "../src/react-app/domains/settings/mobilework/lib/incremental-memory-run";
import { t } from "../src/i18n";

const memoryLibSource = readFileSync(
  join(
    import.meta.dir,
    "../src/react-app/domains/settings/mobilework/lib/conversation-memory.ts",
  ),
  "utf8",
);

type SubmittedPrompt = Parameters<MemoryGenerationClient["session"]["promptAsync"]>[0];

describe("conversation memory generation", () => {
  it("creates the internal session with a fixed title to suppress automatic title generation", () => {
    expect(
      buildMemorySessionCreateInput("E:/workspace", {
        providerID: "DeepSeek",
        modelID: "deepseek-v4-flash",
      }),
    ).toEqual({
      directory: "E:/workspace",
      title: "MobileWork 对话记忆",
      model: { id: "deepseek-v4-flash", providerID: "DeepSeek" },
      metadata: { "mobilework.internal": "memory" },
    });
  });

  it("builds memory input only from user messages after the checkpoint", () => {
    const batch = buildIncrementalUserTranscript(
      [
        { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "规划四川旅游" }] },
        { info: { id: "m2", role: "assistant" }, parts: [{ type: "text", text: "一份很长的旅游攻略" }] },
        { info: { id: "m3", role: "user" }, parts: [{ type: "text", text: "推荐火锅" }] },
        { info: { id: "m4", role: "assistant" }, parts: [{ type: "text", text: "一份很长的火锅清单" }] },
        { info: { id: "m5", role: "user" }, parts: [{ type: "text", text: "我长期不吃香菜" }] },
      ],
      "m3",
    );

    expect(batch).toEqual({
      transcript: "用户：我长期不吃香菜",
      lastMessageId: "m5",
      model: null,
    });
  });

  it("returns no new memory input when the latest user message is already checkpointed", () => {
    const batch = buildIncrementalUserTranscript(
      [
        { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "使用 TypeScript" }] },
        { info: { id: "m2", role: "assistant" }, parts: [{ type: "text", text: "收到" }] },
      ],
      "m1",
    );

    expect(batch).toEqual({ transcript: "", lastMessageId: "m1", model: null });
  });

  it("keeps the newest user text when incremental input exceeds the limit", () => {
    const batch = buildIncrementalUserTranscript([
      { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "旧".repeat(12_000) }] },
      { info: { id: "m2", role: "user" }, parts: [{ type: "text", text: "最新偏好" }] },
    ]);

    expect(batch.transcript.length).toBeLessThanOrEqual(12_000);
    expect(batch.transcript.endsWith("用户：最新偏好")).toBe(true);
    expect(batch.lastMessageId).toBe("m2");
  });

  it("carries the latest user message model into memory generation", () => {
    const batch = buildIncrementalUserTranscript([
      {
        info: {
          id: "m1",
          role: "user",
          model: { providerID: "juzhi-dsv4", modelID: "dsv4" },
        },
        parts: [{ type: "text", text: "第一轮" }],
      },
      {
        info: {
          id: "m2",
          role: "user",
          model: { providerID: "DeepSeek", modelID: "deepseek-v4-flash" },
        },
        parts: [{ type: "text", text: "第二轮" }],
      },
    ]);

    expect(batch.model).toEqual({
      providerID: "DeepSeek",
      modelID: "deepseek-v4-flash",
    });
  });

  it("skips model generation when the checkpoint already covers all user messages", async () => {
    let generated = false;
    let savedCheckpoint: string | null = null;

    const result = await runIncrementalMemoryUpdate({
      loadCheckpoint: async () => "m2",
      loadBatch: async () => ({ transcript: "", lastMessageId: "m2", model: null }),
      generate: async () => {
        generated = true;
        return { ok: true };
      },
      saveCheckpoint: async (messageId) => {
        savedCheckpoint = messageId;
      },
    });

    expect(result).toBe("unchanged");
    expect(generated).toBe(false);
    expect(savedCheckpoint).toBeNull();
  });

  it("advances the checkpoint only after successful memory generation", async () => {
    const savedCheckpoints: string[] = [];
    const loadBatch = async () => ({ transcript: "用户：我长期不吃香菜", lastMessageId: "m3", model: null });

    const failed = await runIncrementalMemoryUpdate({
      loadCheckpoint: async () => "m1",
      loadBatch,
      generate: async () => ({ ok: false }),
      saveCheckpoint: async (messageId) => {
        savedCheckpoints.push(messageId);
      },
    });
    expect(failed).toBe("failed");
    expect(savedCheckpoints).toEqual([]);

    const updated = await runIncrementalMemoryUpdate({
      loadCheckpoint: async () => "m1",
      loadBatch,
      generate: async () => ({ ok: true }),
      saveCheckpoint: async (messageId) => {
        savedCheckpoints.push(messageId);
      },
    });
    expect(updated).toBe("updated");
    expect(savedCheckpoints).toEqual(["m3"]);
  });
});

function completedSummaryMessage(text: string) {
  return {
    info: { id: "msg_summary", role: "assistant", time: { completed: 100 } },
    parts: text ? [{ type: "text", text }] : [],
  };
}

describe("memory summary run", () => {
  it("submits the summary asynchronously and returns the completed text", async () => {
    const submitted: SubmittedPrompt[] = [];
    let stopCalls = 0;
    const client: MemoryGenerationClient = {
      session: {
        promptAsync: async (params) => {
          submitted.push(params);
          return {};
        },
        messages: async () => ({ data: [completedSummaryMessage("整合后的记忆")] }),
        status: async () => ({ data: {} }),
      },
    };

    const result = await awaitMemorySummary({
      client,
      sessionID: "ses_memory",
      directory: "E:/workspace",
      model: { providerID: "DeepSeek", modelID: "deepseek-v4-flash" },
      userText: "请输出整合后的完整记忆摘要。",
      stopSession: async () => {
        stopCalls += 1;
      },
      pollMs: 0,
      idleMs: 10_000,
    });

    expect(result).toEqual({ ok: true, summary: "整合后的记忆" });
    expect(submitted).toEqual([
      {
        sessionID: "ses_memory",
        directory: "E:/workspace",
        model: { providerID: "DeepSeek", modelID: "deepseek-v4-flash" },
        tools: { "*": false },
        system: expect.any(String),
        parts: [{ type: "text", text: "请输出整合后的完整记忆摘要。" }],
      },
    ]);
    expect(stopCalls).toBe(0);
  });

  it("denies the whole tool surface with one wildcard rule instead of naming tools", async () => {
    const submitted: SubmittedPrompt[] = [];
    const client: MemoryGenerationClient = {
      session: {
        promptAsync: async (params) => {
          submitted.push(params);
          return {};
        },
        messages: async () => ({ data: [completedSummaryMessage("整合后的记忆")] }),
        status: async () => ({ data: {} }),
      },
    };

    await awaitMemorySummary({
      client,
      sessionID: "ses_memory",
      directory: "E:/workspace",
      model: { providerID: "DeepSeek", modelID: "deepseek-v4-flash" },
      userText: "请输出整合后的完整记忆摘要。",
      stopSession: async () => undefined,
      pollMs: 0,
      idleMs: 10_000,
    });

    // 引擎把 tools 映射的键名当权限名、按通配符匹配，单个通配符键即可清空工具面；
    // 出现第二个键说明改成了逐名枚举，会随连接器与内置工具变化漏掉工具定义。
    expect(Object.keys(submitted[0].tools ?? {})).toEqual(["*"]);
    expect(submitted[0].tools).toEqual({ "*": false });
  });

  it("reports a submit failure without waiting for the run", async () => {
    let messageReads = 0;
    const result = await awaitMemorySummary({
      client: {
        session: {
          promptAsync: async () => ({ error: new Error("prompt_async rejected") }),
          messages: async () => {
            messageReads += 1;
            return { data: [] };
          },
          status: async () => ({ data: {} }),
        },
      },
      sessionID: "ses_memory",
      directory: "E:/workspace",
      model: { providerID: "DeepSeek", modelID: "deepseek-v4-flash" },
      userText: "请输出整合后的完整记忆摘要。",
      stopSession: async () => undefined,
      pollMs: 0,
      idleMs: 10_000,
    });

    expect(result).toEqual({ ok: false, reason: "error", message: "prompt_async rejected" });
    expect(messageReads).toBe(0);
  });

  it("stops the run before reporting a stalled generation", async () => {
    let stopCalls = 0;
    let statusReads = 0;
    const result = await awaitMemorySummary({
      client: {
        session: {
          promptAsync: async () => ({}),
          messages: async () => ({ data: [] }),
          status: async () => {
            statusReads += 1;
            return { data: { ses_memory: { type: "idle" } } };
          },
        },
      },
      sessionID: "ses_memory",
      directory: "E:/workspace",
      model: { providerID: "DeepSeek", modelID: "deepseek-v4-flash" },
      userText: "请输出整合后的完整记忆摘要。",
      stopSession: async () => {
        stopCalls += 1;
      },
      pollMs: 0,
      idleMs: 0,
    });

    expect(result).toEqual({
      ok: false,
      reason: "error",
      message: t("mw_settings.memory.generation_stalled"),
    });
    expect(stopCalls).toBe(1);
    expect(statusReads).toBeGreaterThan(0);
  });

  it("重试耗尽先中止记忆，再返回普通会话同源错误", async () => {
    let stopCalls = 0;
    const result = await awaitMemorySummary({
      client: {
        session: {
          promptAsync: async () => ({}),
          messages: async () => ({ data: [] }),
          status: async () => ({ data: { ses_memory: { type: "retry", attempt: 10 } } }),
        },
      },
      sessionID: "ses_memory",
      directory: "E:/workspace",
      model: { providerID: "DeepSeek", modelID: "deepseek-v4-flash" },
      userText: "请输出整合后的完整记忆摘要。",
      stopSession: async () => {
        stopCalls += 1;
      },
      pollMs: 0,
      idleMs: 0,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected error");
    expect(result.message).toContain("MW103050002");
    expect(stopCalls).toBe(1);
  });

  it("treats a completed run without text as empty output", async () => {
    const result = await awaitMemorySummary({
      client: {
        session: {
          promptAsync: async () => ({}),
          messages: async () => ({ data: [completedSummaryMessage("")] }),
          status: async () => ({ data: {} }),
        },
      },
      sessionID: "ses_memory",
      directory: "E:/workspace",
      model: { providerID: "DeepSeek", modelID: "deepseek-v4-flash" },
      userText: "请输出整合后的完整记忆摘要。",
      stopSession: async () => undefined,
      pollMs: 0,
      idleMs: 10_000,
    });

    expect(result).toEqual({ ok: false, reason: "empty" });
  });
});

describe("memory summary verdict", () => {
  it("maps every terminal state to a result", () => {
    expect(
      resolveMemorySummaryResult({ text: "  记忆  ", error: null, reason: "completed" }),
    ).toEqual({ ok: true, summary: "记忆" });
    expect(resolveMemorySummaryResult({ text: "", error: null, reason: "completed" })).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(
      resolveMemorySummaryResult({
        text: "半成品",
        error: new Error("provider unavailable"),
        reason: "error",
      }),
    ).toEqual({ ok: false, reason: "error", message: "provider unavailable" });
    expect(resolveMemorySummaryResult({ text: "", error: null, reason: "stalled" }).ok).toBe(false);
  });
});

describe("memory temp session lifecycle", () => {
  it("never issues the synchronous prompt that the 120s proxy budget aborts", () => {
    expect(memoryLibSource).not.toMatch(/client\.session\.prompt\(/);
  });

  it("wires the run abort so the temp session is deleted only after the run ends", () => {
    expect(memoryLibSource).toMatch(/stopSession: \(\) => abortSessionSafe\(client, session\.id\)/);
    expect(memoryLibSource).toMatch(/await awaitMemorySummary\(\{/);
  });

  it("reuses the source session's directory for the temp session（H4-01d(b)）", () => {
    // 创建时带「目录来源」内部头（服务的目录复用只对内部会话开放）。
    expect(memoryLibSource).toMatch(
      /client\.session\.create\(buildMemorySessionCreateInput\(workspaceRoot, model\), \{\s*headers: \{ \[SESSION_DIRECTORY_SOURCE_HEADER\]: sourceSessionId \},/,
    );
    // 落点以引擎返回的 session.directory 为准，等待器与删除都按它走（传 workspaceRoot 会打到
    // 另一个实例：读不到消息，也删不掉会话）。
    expect(memoryLibSource).toMatch(/sessionDirectory = session\.directory/);
    expect(memoryLibSource).toMatch(/directory: sessionDirectory,/);
    expect(memoryLibSource).toMatch(/client\.session\.delete\(\{ sessionID: ephemeralSessionId, directory: sessionDirectory \}\)/);
  });
});


it("记忆持续生成超过五分钟仍可正常完成", async () => {
  let now = 0;
  let stopCalls = 0;
  const result = await awaitMemorySummary({
    client: { session: {
      promptAsync: async () => ({}),
      messages: async () => ({ data: [{ info: { id: "m", role: "assistant",
        time: now > 360000 ? { completed: 360001 } : undefined },
        parts: [{ type: "text", text: "整理后的记忆" }] }] }),
      status: async (): ReturnType<MemoryGenerationClient["session"]["status"]> => ({ data: now > 360000 ? {} : { memory: { type: "busy" } } }),
    } },
    sessionID: "memory", directory: "workspace",
    model: { providerID: "test", modelID: "test" }, userText: "测试对话",
    now: () => now, sleep: async (ms) => { now += ms; },
    stopSession: async () => { stopCalls += 1; },
  });
  expect(result).toEqual({ ok: true, summary: "整理后的记忆" });
  expect(stopCalls).toBe(0);
  expect(now).toBeGreaterThan(360000);
});

it("记忆重试耗尽后中止，停止失败不覆盖原始耗尽错误", async () => {
  let stopCalls = 0;
  const result = await awaitMemorySummary({
    client: { session: {
      promptAsync: async () => ({}), messages: async () => ({ data: [] }),
      status: async () => ({ data: { memory: { type: "retry", attempt: 10 } } }),
    } },
    sessionID: "memory", directory: "workspace",
    model: { providerID: "test", modelID: "test" }, userText: "测试对话",
    sleep: async () => {},
    stopSession: async () => { stopCalls += 1; throw new Error("停止失败"); },
  });
  expect(stopCalls).toBe(1);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("预期记忆生成失败");
  expect(result.reason).toBe("error");
  expect(result.message).toContain("MW103050002");
});

describe("hidden memory sessions", () => {
  it("隐藏渲染层自己创建的记忆整理会话（metadata 内部标记）", () => {
    expect(
      isHiddenMemorySession({
        id: "ses_memory",
        title: "MobileWork 对话记忆",
        metadata: { "mobilework.internal": "memory" },
      }),
    ).toBe(true);
  });

  for (const title of ["session memory", "memory extraction", "memory consolidation"]) {
    it(`隐藏引擎自建的记忆子会话：${title}`, () => {
      expect(
        isHiddenMemorySession({ id: "ses_engine_memory", parentID: "ses_root", title }),
      ).toBe(true);
    });
  }

  it("标题带空白也按同一口径隐藏", () => {
    expect(
      isHiddenMemorySession({
        id: "ses_engine_memory",
        parentID: "  ses_root  ",
        title: " session memory ",
      }),
    ).toBe(true);
  });

  it("根会话标题恰好同名时不隐藏（用户自己的任务）", () => {
    for (const title of ["session memory", "memory extraction", "memory consolidation"]) {
      expect(isHiddenMemorySession({ id: "ses_user_task", title })).toBe(false);
    }
  });

  it("不隐藏普通子会话（子智能体任务仍可在会话树里展开）", () => {
    expect(
      isHiddenMemorySession({ id: "ses_subagent", parentID: "ses_root", title: "调研子任务" }),
    ).toBe(false);
    expect(
      isHiddenMemorySession({ id: "ses_child", parentID: "ses_root", title: "session memory notes" }),
    ).toBe(false);
  });
});
