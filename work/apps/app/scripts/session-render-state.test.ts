import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";

import type { OpenworkSessionSnapshot } from "../src/app/lib/openwork-server";
import {
  deriveRenderedSessionMessages,
  resolveRenderedSessionSnapshot,
} from "../src/react-app/domains/session/surface/session-render-state";
import { reconcileTranscriptMessages } from "../src/react-app/domains/session/sync/transcript-reconcile";
import {
  createOptimisticUserMessage,
  messageHasRenderableContent,
} from "../src/react-app/domains/session/sync/optimistic-user-message";
import { upsertMessageByChronology } from "../src/react-app/domains/session/sync/message-merge";
import { describeOpencodeSessionError } from "../src/react-app/domains/session/sync/usechat-adapter";
import { t } from "../src/i18n";

function snapshotWithMessages(
  messages: Array<{ id: string; role: "user" | "assistant"; text: string; created?: number }>,
  sessionId = "ses_test",
): OpenworkSessionSnapshot {
  return {
    session: {
      id: sessionId,
      parentID: undefined,
      title: "Test session",
      time: { created: 1, updated: 2 },
      share: undefined,
      version: "0",
    },
    messages: messages.map((message, index) => ({
      info: {
        id: message.id,
        role: message.role,
        sessionID: sessionId,
        time: { created: message.created ?? index + 1 },
      },
      parts: [
        {
          id: `part_${message.id}`,
          type: "text",
          text: message.text,
          sessionID: sessionId,
          messageID: message.id,
        },
      ],
    })),
    todos: [],
    status: { type: "idle" },
  } as unknown as OpenworkSessionSnapshot;
}

function uiMessage(id: string, role: "user" | "assistant", text: string, created?: number): UIMessage {
  return {
    id,
    role,
    ...(typeof created === "number" ? { metadata: { opencode: { created } } } : {}),
    parts: [{ type: "text", text, state: "done" }],
  };
}

function snapshotWithText(text: string, sessionId = "ses_test"): OpenworkSessionSnapshot {
  return snapshotWithMessages([{ id: "msg_user", role: "user", text }], sessionId);
}

describe("reconcileTranscriptMessages", () => {
  it("hydrates an empty transcript cache from the snapshot", () => {
    const snapshot = [uiMessage("msg_user", "user", "hello")];

    expect(reconcileTranscriptMessages({
      currentMessages: [],
      snapshotMessages: snapshot,
      reason: "snapshot",
    })).toBe(snapshot);
  });

  it("does not clear live messages when a snapshot is temporarily empty", () => {
    const current = [
      uiMessage("msg_user", "user", "latest prompt"),
      uiMessage("msg_assistant", "assistant", "latest answer"),
    ];

    expect(reconcileTranscriptMessages({
      currentMessages: current,
      snapshotMessages: [],
      reason: "snapshot",
    })).toBe(current);
  });

  it("keeps older cached messages when a busy snapshot only contains the active tail", () => {
    const merged = reconcileTranscriptMessages({
      snapshotMessages: [uiMessage("msg_current_user", "user", "latest prompt")],
      currentMessages: [
        uiMessage("msg_old_user", "user", "old prompt"),
        uiMessage("msg_old_assistant", "assistant", "old answer"),
        uiMessage("msg_current_user", "user", "latest"),
      ],
      reason: "snapshot",
    });

    expect(merged.map((message) => message.id)).toEqual([
      "msg_old_user",
      "msg_old_assistant",
      "msg_current_user",
    ]);
    expect(merged[2]?.parts[0]).toMatchObject({ text: "latest prompt" });
  });

  it("keeps snapshot history and live-only tail messages together", () => {
    const merged = reconcileTranscriptMessages({
      currentMessages: [
        uiMessage("msg_current_user", "user", "latest prompt"),
        uiMessage("msg_current_assistant", "assistant", "streaming answer"),
      ],
      snapshotMessages: [
        uiMessage("msg_old_user", "user", "old prompt"),
        uiMessage("msg_old_assistant", "assistant", "old answer"),
      ],
      reason: "snapshot",
    });

    expect(merged.map((message) => message.id)).toEqual([
      "msg_old_user",
      "msg_old_assistant",
      "msg_current_user",
      "msg_current_assistant",
    ]);
  });

  it("keeps longer live text when the snapshot lags the event stream", () => {
    const merged = reconcileTranscriptMessages({
      currentMessages: [
        uiMessage("msg_user", "user", "hello"),
        uiMessage("msg_assistant", "assistant", "finished answer"),
      ],
      snapshotMessages: [
        uiMessage("msg_user", "user", "hello"),
        uiMessage("msg_assistant", "assistant", "finished"),
      ],
      reason: "snapshot",
    });

    expect(merged[1]?.parts[0]).toMatchObject({ text: "finished answer" });
  });

  it("inserts cached-only message blocks by timestamp instead of appending them", () => {
    const merged = reconcileTranscriptMessages({
      currentMessages: [
        uiMessage("msg_block1", "user", "block 1", 1),
        uiMessage("msg_block2", "assistant", "block 2", 2),
        uiMessage("msg_block3", "user", "block 3", 3),
        uiMessage("msg_block4", "assistant", "block 4", 4),
        uiMessage("msg_streaming", "assistant", "streaming", 5),
      ],
      snapshotMessages: [
        uiMessage("msg_block1", "user", "block 1", 1),
        uiMessage("msg_block3", "user", "block 3", 3),
        uiMessage("msg_block4", "assistant", "block 4", 4),
      ],
      reason: "snapshot",
    });

    expect(merged.map((message) => message.id)).toEqual([
      "msg_block1",
      "msg_block2",
      "msg_block3",
      "msg_block4",
      "msg_streaming",
    ]);
  });
});

describe("upsertMessageByChronology", () => {
  it("inserts a late-arriving user message before the assistant reply by timestamp", () => {
    // SSE 乱序：助手回复事件先进缓存、用户消息事件后到——用户消息必须插回
    // 助手之前，而不是落到列表末尾（输入/输出反转的回归用例）。
    const messages = [uiMessage("msg_assistant", "assistant", "answer", 2)];

    const next = upsertMessageByChronology(messages, uiMessage("msg_user", "user", "question", 1));

    expect(next.map((message) => message.id)).toEqual(["msg_user", "msg_assistant"]);
  });

  it("merges an existing message in place without reordering or dropping parts", () => {
    const messages = [
      uiMessage("msg_user", "user", "question", 1),
      uiMessage("msg_assistant", "assistant", "answer", 2),
    ];

    const next = upsertMessageByChronology(messages, {
      id: "msg_user",
      role: "user",
      metadata: { opencode: { created: 1 } },
      parts: [],
    });

    expect(next.map((message) => message.id)).toEqual(["msg_user", "msg_assistant"]);
    expect(next[0]?.parts[0]).toMatchObject({ text: "question" });
  });

  it("appends a new message without a timestamp to the end", () => {
    const messages = [uiMessage("msg_user", "user", "question", 1)];

    const next = upsertMessageByChronology(messages, { id: "msg_stub", role: "assistant", parts: [] });

    expect(next.map((message) => message.id)).toEqual(["msg_user", "msg_stub"]);
  });

  it("positions an untimestamped message next to its source-order neighbors", () => {
    const sourceOrder = [
      uiMessage("msg_before", "user", "before"),
      uiMessage("msg_new", "assistant", "new"),
      uiMessage("msg_after", "user", "after"),
    ];
    const messages = [sourceOrder[0]!, sourceOrder[2]!];

    const next = upsertMessageByChronology(messages, sourceOrder[1]!, sourceOrder);

    expect(next.map((message) => message.id)).toEqual(["msg_before", "msg_new", "msg_after"]);
  });

  it("gives the optimistic user message a local created timestamp", () => {
    const optimistic = createOptimisticUserMessage("ses_ts", "你好");

    expect(optimistic).not.toBeNull();
    expect(optimistic?.metadata).toMatchObject({ opencode: { created: expect.any(Number) } });
  });
});

describe("deriveRenderedSessionMessages", () => {
  it("renders the optimistic first user prompt from the canonical transcript", () => {
    const optimistic = createOptimisticUserMessage("ses_new_task", "你是谁");

    expect(optimistic).not.toBeNull();
    const messages = deriveRenderedSessionMessages({
      transcriptState: optimistic ? [optimistic] : [],
    });

    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe("user");
    expect(messages[0]?.parts[0]).toMatchObject({ text: "你是谁" });
  });

  it("ignores empty live message shells while keeping the optimistic first prompt visible", () => {
    const optimistic = createOptimisticUserMessage("ses_new_task_shell", "你是谁");
    const emptyShell: UIMessage = { id: "msg_real_user_shell", role: "user", parts: [] };

    expect(messageHasRenderableContent(emptyShell)).toBe(false);
    const messages = deriveRenderedSessionMessages({
      transcriptState: optimistic ? [emptyShell, optimistic] : [emptyShell],
    });

    expect(messages.map((message) => message.id)).toEqual(
      optimistic ? [optimistic.id] : [],
    );
    expect(messages[0]?.parts[0]).toMatchObject({ text: "你是谁" });
  });

  it("renders only canonical cache content after snapshot ingestion", () => {
    const currentMessages = [
      uiMessage("msg_real_user", "user", "你是谁"),
      uiMessage("msg_real_assistant", "assistant", "我是 MobileWork。"),
    ];
    const messages = deriveRenderedSessionMessages({
      transcriptState: currentMessages,
    });

    expect(messages.map((message) => message.id)).toEqual(["msg_real_user", "msg_real_assistant"]);
    expect(messages[0]?.parts[0]).toMatchObject({ text: "你是谁" });
  });

  it("keeps canonical text without consulting a second render source", () => {
    const cached: UIMessage[] = [
      uiMessage("msg_user", "user", "snapshot text plus live tail", 1),
    ];

    const messages = deriveRenderedSessionMessages({ transcriptState: cached });

    expect(messages[0]?.parts[0]).toMatchObject({ text: "snapshot text plus live tail" });
  });

  it("preserves canonical history and the active turn in order", () => {
    const messages = deriveRenderedSessionMessages({
      transcriptState: [
        uiMessage("msg_old_user", "user", "old prompt"),
        uiMessage("msg_old_assistant", "assistant", "old answer"),
        {
          id: "msg_current_user",
          role: "user",
          parts: [{ type: "text", text: "latest prompt", state: "done" }],
        },
        {
          id: "msg_current_assistant",
          role: "assistant",
          parts: [{ type: "text", text: "streaming answer", state: "streaming" }],
        },
      ],
    });

    expect(messages.map((message) => message.id)).toEqual([
      "msg_old_user",
      "msg_old_assistant",
      "msg_current_user",
      "msg_current_assistant",
    ]);
  });

  it("keeps the chronology already established by canonical ingestion", () => {
    const messages = deriveRenderedSessionMessages({
      transcriptState: [
        uiMessage("msg_block1", "user", "block 1", 1),
        uiMessage("msg_block2", "assistant", "block 2", 2),
        uiMessage("msg_block3", "user", "block 3", 3),
        uiMessage("msg_block4", "assistant", "block 4", 4),
        uiMessage("msg_streaming", "assistant", "streaming", 5),
      ],
    });

    expect(messages.map((message) => message.id)).toEqual([
      "msg_block1",
      "msg_block2",
      "msg_block3",
      "msg_block4",
      "msg_streaming",
    ]);
  });

  it("returns an empty list when the canonical cache is empty", () => {
    expect(deriveRenderedSessionMessages({ transcriptState: [] })).toEqual([]);
  });

  it("keeps a cached snapshot as metadata only; messages still require canonical ingestion", () => {
    const cached = snapshotWithText("current session", "ses_current");
    const snapshot = resolveRenderedSessionSnapshot({
      currentSnapshot: null,
      cachedRendered: cached,
    });

    expect(snapshot).toBe(cached);
    expect(deriveRenderedSessionMessages({ transcriptState: [] })).toEqual([]);
  });
});

describe("describeOpencodeSessionError", () => {
  it("never leaks raw provider text, status lines, or response bodies into the bubble", () => {
    const description = describeOpencodeSessionError({
      name: "APIError",
      data: {
        message: "Service unavailable",
        statusCode: 503,
        isRetryable: true,
        responseBody: "upstream overloaded",
      },
    });
    expect(description).toBe(t("errors.model.unavailable.provider_unavailable.description"));
    expect(description).not.toContain("Service unavailable");
    expect(description).not.toContain("503");
    expect(description).not.toContain("upstream overloaded");
  });

  it("maps named errors to localized labels even when opencode omits a message", () => {
    expect(describeOpencodeSessionError({
      name: "MessageOutputLengthError",
      data: {},
    })).toBe(t("app.error_message_output_length"));
    expect(describeOpencodeSessionError({
      name: "StructuredOutputError",
      data: { message: "Invalid JSON", retries: 3 },
    })).toBe(t("app.error_structured_output"));
    expect(describeOpencodeSessionError({
      name: "ProviderAuthError",
      data: { message: "bad key" },
    })).toBe(t("errors.auth.failed.app_provider_auth.description"));
  });

  it("classifies provider context-length rejections as context overflow", () => {
    // 截图里的真实形状:OpenAI 兼容网关的 400 BadRequestError,带整段英文说明和
    // JSON responseBody。气泡里只能出现本地化话术,一个字符的原文都不能漏。
    const description = describeOpencodeSessionError({
      name: "BadRequestError",
      data: {
        message: "This model's maximum context length is 135168 tokens. However, you requested 32000 output tokens. (parameter=input_tokens, value=103169)",
        statusCode: 400,
        responseBody: "{\"error\":{\"message\":\"This model's maximum context length is 135168 tokens\",\"type\":\"BadRequestError\",\"param\":\"input_tokens\",\"code\":400}}",
      },
    });
    expect(description).toBe(t("app.error_context_overflow"));
    expect(description).not.toContain("input_tokens");
    expect(description).not.toContain("BadRequestError");
  });

  it("recognizes the major providers' context-overflow phrasings", () => {
    for (const message of [
      "This model's maximum context length is 135168 tokens.",
      "context_length_exceeded: too many tokens",
      "prompt is too long: 200000 tokens > 199999 maximum",
      "The context window is full",
    ]) {
      expect(describeOpencodeSessionError({ name: "APIError", data: { message } }))
        .toBe(t("app.error_context_overflow"));
    }
  });

  it("maps 401/429 statuses to auth/rate-limit labels", () => {
    expect(describeOpencodeSessionError({
      name: "APIError",
      data: { message: "unauthorized", statusCode: 401 },
    })).toBe(t("errors.auth.failed.app_provider_auth.description"));
    expect(describeOpencodeSessionError({
      name: "APIError",
      data: { message: "slow down", statusCode: 429 },
    })).toBe(t("app.error_rate_limit"));
  });
});

describe("R12 引用稳定（下游 memo 不被击穿）", () => {
  it("同一快照重复派生：未被 delta 触碰的消息引用逐条相等", () => {
    const liveU1 = uiMessage("u1", "user", "问题一", 1);
    const liveA1 = uiMessage("a1", "assistant", "回答一", 2);
    const liveU2 = uiMessage("u2", "user", "问题二", 3);
    const liveA2v1 = uiMessage("a2", "assistant", "回答二中", 4);

    const first = deriveRenderedSessionMessages({
      transcriptState: [liveU1, liveA1, liveU2, liveA2v1],
    });

    // 模拟一次 delta flush：只有目标消息被克隆（appendDelta 语义），其余引用不变。
    const liveA2v2 = { ...liveA2v1, parts: [{ type: "text" as const, text: "回答二中间", state: "done" as const }] };
    const second = deriveRenderedSessionMessages({
      transcriptState: [liveU1, liveA1, liveU2, liveA2v2],
    });

    const firstById = new Map(first.map((message) => [message.id, message]));
    expect(second.length).toBe(first.length);
    for (const message of second) {
      if (message.id === "a2") continue;
      // firstById.get 返回 T | undefined，直接喂给 toBe 参数类型不匹配。用 throw
      // 而非 expect(...).toBeDefined()——后者不是 TS 类型守卫，窄化不了。
      const previous = firstById.get(message.id);
      if (!previous) throw new Error(`首帧缺少消息 ${message.id}`);
      expect(message).toBe(previous);
    }
    // delta 目标必须拿到更长文本，但允许是新对象。
    const a2 = second.find((message) => message.id === "a2");
    expect(a2?.parts[0]?.type === "text" && a2.parts[0].text).toBe("回答二中间");
  });
});
