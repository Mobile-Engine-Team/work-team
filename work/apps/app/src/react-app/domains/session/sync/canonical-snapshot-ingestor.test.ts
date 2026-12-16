import { beforeEach, describe, expect, test } from "bun:test";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import type { UIMessage } from "ai";
import { QueryClient } from "@tanstack/react-query";

import { useSessionActivityStore } from "../status/session-activity-store";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "../../../../app/types";
import { createOptimisticUserMessage } from "./optimistic-user-message";
import { ingestCanonicalSnapshot, ingestHistoricalTranscriptPage, type CanonicalSnapshotIngestInput } from "./canonical-snapshot-ingestor";
import { statusKey, transcriptKey } from "./sync-types";

const workspaceId = "workspace-snapshot";
const sessionId = "session-snapshot";

function rawMessages(
  messages: Array<{
    info: Record<string, unknown>;
    parts: Array<Record<string, unknown>>;
  }>,
): CanonicalSnapshotIngestInput["rawMessages"] {
  // The upstream SDK message union requires provider-specific fields that this
  // adapter never reads. Keep fixtures limited to the actual snapshot contract.
  return messages as unknown as CanonicalSnapshotIngestInput["rawMessages"];
}

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});

describe("ingestCanonicalSnapshot", () => {
  test("首次加载移除旧占位并同时播种 canonical transcript 与运行状态", () => {
    const queryClient = new QueryClient();
    const optimistic = createOptimisticUserMessage(sessionId, "你好");
    expect(optimistic).not.toBeNull();
    queryClient.setQueryData(transcriptKey(workspaceId, sessionId), [optimistic]);

    const result = ingestCanonicalSnapshot({
      queryClient,
      workspaceId,
      sessionId,
      status: { type: "busy" },
      rawMessages: rawMessages([
        {
          info: { id: "user-1", role: "user", time: { created: 1 } },
          parts: [{ id: "part-user-1", type: "text", text: "你好" }],
        },
      ]),
      mafController: null,
      mafGateRequired: false,
      removeOptimisticWhenRenderable: true,
    });

    expect(result.canonical.map((message) => message.id)).toEqual(["user-1"]);
    expect(queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId))).toEqual(result.canonical);
    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toEqual({ type: "busy" });
    expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("thinking");
  });

  test("重连快照不能让 canonical transcript 从较长的 SSE 文本倒退", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(transcriptKey(workspaceId, sessionId), [{
      id: "assistant-1",
      role: "assistant",
      parts: [{ type: "text", text: "已经通过 SSE 揭示的完整内容", state: "streaming" }],
    }]);

    const result = ingestCanonicalSnapshot({
      queryClient,
      workspaceId,
      sessionId,
      status: { type: "idle" },
      rawMessages: rawMessages([
        {
          info: {
            id: "assistant-1",
            parentID: "user-1",
            role: "assistant",
            time: { created: 2, completed: 3 },
          },
          parts: [{ id: "part-assistant-1", type: "text", text: "较短快照" }],
        },
      ]),
      mafController: null,
      mafGateRequired: false,
    });

    const part = result.canonical[0]?.parts[0];
    expect(part && "text" in part ? part.text : null).toBe("已经通过 SSE 揭示的完整内容");
  });

  test("断连期间的 auto compaction：快照里的最新 user 消息前移 generation", () => {
    // 断流窗口里引擎压缩并插入 synthetic 续跑消息，SSE 一帧都收不到；
    // 重连对账的快照是补回这个身份的唯一通道（与 SSE 路径同一迁移规则）。
    const queryClient = new QueryClient();
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, "user-1");
    activity.markRunSubmitted(workspaceId, sessionId, "user-1");
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });

    ingestCanonicalSnapshot({
      queryClient,
      workspaceId,
      sessionId,
      status: { type: "busy" },
      rawMessages: rawMessages([
        {
          info: { id: "user-1", role: "user", time: { created: 1 } },
          parts: [{ id: "part-user-1", type: "text", text: "真实 prompt" }],
        },
        {
          info: { id: "user-2-synthetic", role: "user", time: { created: 2 } },
          parts: [{ id: "part-user-2", type: "text", text: "Continue if you have next steps…" }],
        },
        {
          info: { id: "assistant-1", parentID: "user-2-synthetic", role: "assistant", time: { created: 3 } },
          parts: [{ id: "part-assistant-1", type: "text", text: "压缩后续跑输出" }],
        },
      ]),
      mafController: null,
      mafGateRequired: false,
    });

    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation).toBe("user-2-synthetic");
  });

  test("快照过滤续跑 user 后 generation 仍迁移到续跑身份", () => {
    // output-length 续跑 user 在 transcript 里被隐藏（isOutputLengthContinuation），
    // 但失败恢复段的 assistant parentID 指向它：generation 迁移必须从 raw 列表取头，
    // 否则快照对账后完成帧匹配/transcript 翻案永远拿不到这段归属（与 SSE 路径
    // migrateSessionRunGeneration 同规则）。
    const queryClient = new QueryClient();
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, "user-1");
    activity.markRunSubmitted(workspaceId, sessionId, "user-1");
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });

    const result = ingestCanonicalSnapshot({
      queryClient,
      workspaceId,
      sessionId,
      status: { type: "idle" },
      rawMessages: rawMessages([
        {
          info: { id: "user-1", role: "user", time: { created: 1 } },
          parts: [{ id: "part-user-1", type: "text", text: "真实 prompt" }],
        },
        {
          info: { id: "assistant-1", parentID: "user-1", role: "assistant", finish: "length",
            time: { created: 2, completed: 3 }, tokens: { output: 100 } },
          parts: [{ id: "part-assistant-1", type: "text", text: "截断的第一段" }],
        },
        {
          info: { id: "user-2-cont", role: "user", outputLengthContinuation: true, time: { created: 4 } },
          parts: [{ id: "part-user-2", type: "text", text: "继续输出剩余内容", synthetic: true }],
        },
        {
          info: { id: "assistant-2", parentID: "user-2-cont", role: "assistant", finish: "length",
            time: { created: 5, completed: 6 }, tokens: { output: 100 },
            outputLengthRecovery: { state: "failed", rootMessageId: "user-1", reason: "budget-exhausted" } },
          parts: [{ id: "part-assistant-2", type: "text", text: "续跑后仍截断" }],
        },
      ]),
      mafController: null,
      mafGateRequired: false,
    });

    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation).toBe("user-2-cont");
    // transcript 隐藏续跑 user（无 user-2-cont 气泡），续跑段 assistant 正常合入；
    // 两条截断 assistant 各自的 session-error:* 错误气泡归 output-length-flow 管辖。
    const ids = result.canonical.map((message) => message.id);
    expect(ids).toContain("assistant-1");
    expect(ids).toContain("assistant-2");
    expect(ids).not.toContain("user-2-cont");
  });
  test("陈旧快照不回退 generation（latest user 不新于当前身份）", () => {
    const queryClient = new QueryClient();
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, "user-2");
    activity.markRunSubmitted(workspaceId, sessionId, "user-2");
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });

    ingestCanonicalSnapshot({
      queryClient,
      workspaceId,
      sessionId,
      status: { type: "busy" },
      rawMessages: rawMessages([
        {
          info: { id: "user-1", role: "user", time: { created: 1 } },
          parts: [{ id: "part-user-1", type: "text", text: "上一轮 prompt" }],
        },
      ]),
      mafController: null,
      mafGateRequired: false,
    });

    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation).toBe("user-2");
  });

  test("历史快照读取期间开始新 run：只合并 transcript，不结算新 generation", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<SessionStatus>(statusKey(workspaceId, sessionId), { type: "busy" });

    // 历史快照请求发出时会话尚未运行；请求返回前，用户提交了新消息。
    const runGenerationAtReadStart = useSessionActivityStore
      .getState()
      .getRun(workspaceId, sessionId)
      .generation;
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, "user-new");
    activity.markRunSubmitted(workspaceId, sessionId, "user-new");

    const result = ingestCanonicalSnapshot({
      queryClient,
      workspaceId,
      sessionId,
      status: { type: "idle" },
      rawMessages: rawMessages([{
        info: { id: "user-history", role: "user", time: { created: 1 } },
        parts: [{ id: "part-user-history", type: "text", text: "历史消息" }],
      }]),
      mafController: null,
      mafGateRequired: false,
      runGenerationAtReadStart,
    });

    expect(result.lifecycleSnapshotIsCurrent).toBe(false);
    expect(result.canonical.map((message) => message.id)).toEqual(["user-history"]);
    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toEqual({ type: "busy" });
    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation).toBe("user-new");
  });
});

describe("撤销游标把出错轮藏掉", () => {
  test("游标之后的合成错误消息被切掉，会话错误一并作废", () => {
    const queryClient = new QueryClient();
    const syntheticId = `${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}assistant-2`;
    // 缓存里是「上一轮失败」的完整现场：用户消息 + 助手消息 + 合成错误卡片。
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), [
      { id: "user-1", role: "user", parts: [{ type: "text", text: "第一轮" }] },
      { id: "assistant-1", role: "assistant", parts: [{ type: "text", text: "第一轮回复" }] },
      { id: "user-2", role: "user", parts: [{ type: "text", text: "第二轮" }] },
      { id: "assistant-2", role: "assistant", parts: [{ type: "text", text: "第二轮回复" }] },
      { id: syntheticId, role: "assistant", parts: [{ type: "text", text: "会话失败" }] },
    ]);
    useSessionActivityStore.getState().setError(workspaceId, sessionId, "会话失败");

    ingestCanonicalSnapshot({
      queryClient,
      workspaceId,
      sessionId,
      status: { type: "idle" },
      rawMessages: rawMessages([
        {
          info: { id: "user-1", role: "user", time: { created: 1 } },
          parts: [{ id: "part-user-1", type: "text", text: "第一轮" }],
        },
        {
          info: { id: "assistant-1", parentID: "user-1", role: "assistant", time: { created: 2, completed: 3 } },
          parts: [{ id: "part-assistant-1", type: "text", text: "第一轮回复" }],
        },
        {
          info: { id: "user-2", role: "user", time: { created: 4 } },
          parts: [{ id: "part-user-2", type: "text", text: "第二轮" }],
        },
      ]),
      mafController: null,
      mafGateRequired: false,
      revertMessageId: "user-2",
    });

    const ids = queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId))?.map((message) => message.id);
    expect(ids).not.toContain(syntheticId);
    // 撤销掉的那一轮失败已被用户放弃：错误状态不能留到下一轮（否则没有合成消息时
    // 它会退回 trailingStatus，挂到上一条助手消息末尾继续显示一张卡）。
    expect(useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId]?.errorActive).toBe(false);
  });
});

describe("快照对账结束断连期间已完成的压缩", () => {
  /** 让会话处于「活跃 run + 压缩中」，返回本次压缩的 startedAt。 */
  function beginCompacting() {
    const activity = useSessionActivityStore.getState();
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
    activity.beginCompaction(workspaceId, sessionId, "auto");
    return activity.getCompaction(workspaceId, sessionId)!.startedAt;
  }

  function completedSummary(created: number) {
    return {
      info: {
        id: `summary-${created}`,
        role: "assistant",
        parentID: "user-1",
        summary: true,
        time: { created, completed: created + 1 },
        finish: "stop",
      },
      parts: [{ id: `part-summary-${created}`, type: "text", text: "## Goal\n…" }],
    };
  }

  test("快照含本次压缩的完成 summary（created >= startedAt）→ 结束压缩态并打 compacted 标记", () => {
    const startedAt = beginCompacting();

    const result = ingestCanonicalSnapshot({
      queryClient: new QueryClient(),
      workspaceId,
      sessionId,
      status: { type: "busy" },
      rawMessages: rawMessages([completedSummary(startedAt + 1000)]),
      mafController: null,
      mafGateRequired: false,
    });

    expect(useSessionActivityStore.getState().getCompaction(workspaceId, sessionId)).toBeNull();
    const summary = result.canonical.find((message) => message.id === `summary-${startedAt + 1000}`);
    expect(summary?.metadata).toMatchObject({ opencode: { summary: true, compacted: true } });
  });

  test("只有更早一轮的完成 summary（created < startedAt）→ 不误清本轮压缩", () => {
    const startedAt = beginCompacting();

    ingestCanonicalSnapshot({
      queryClient: new QueryClient(),
      workspaceId,
      sessionId,
      status: { type: "busy" },
      rawMessages: rawMessages([completedSummary(startedAt - 60_000)]),
      mafController: null,
      mafGateRequired: false,
    });

    expect(useSessionActivityStore.getState().getCompaction(workspaceId, sessionId)).not.toBeNull();
  });

  test("快照里只有 summary 壳（无 completed）→ 压缩仍在进行，态保留", () => {
    const startedAt = beginCompacting();

    ingestCanonicalSnapshot({
      queryClient: new QueryClient(),
      workspaceId,
      sessionId,
      status: { type: "busy" },
      rawMessages: rawMessages([{
        info: {
          id: "summary-shell",
          role: "assistant",
          parentID: "user-1",
          summary: true,
          time: { created: startedAt + 1000 },
        },
        parts: [],
      }]),
      mafController: null,
      mafGateRequired: false,
    });

    expect(useSessionActivityStore.getState().getCompaction(workspaceId, sessionId)).not.toBeNull();
  });
});

describe("ingestHistoricalTranscriptPage（向上滚动加载更多）", () => {
  test("旧页按时间插位补进 transcript 头部，且不让 SSE 已揭示的长文本回退", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(transcriptKey(workspaceId, sessionId), [{
      id: "assistant-later",
      role: "assistant",
      parts: [{ type: "text", text: "SSE 已流式揭示的完整内容", state: "streaming" }],
      metadata: { opencode: { created: 300 } },
    }]);

    ingestHistoricalTranscriptPage({
      queryClient,
      workspaceId,
      sessionId,
      rawMessages: rawMessages([
        {
          info: { id: "user-old", role: "user", time: { created: 100 } },
          parts: [{ id: "part-user-old", type: "text", text: "更早的提问" }],
        },
        {
          info: { id: "assistant-old", parentID: "user-old", role: "assistant", time: { created: 200, completed: 250 } },
          parts: [{ id: "part-assistant-old", type: "text", text: "更早的回答" }],
        },
      ]),
    });

    const canonical = queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    expect(canonical.map((message) => message.id)).toEqual(["user-old", "assistant-old", "assistant-later"]);
    const laterText = canonical[2]?.parts[0];
    expect(laterText && "text" in laterText ? laterText.text : null).toBe("SSE 已流式揭示的完整内容");
  });

  test("旧页合并只写 transcript：不播种 status、不迁移 generation", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<SessionStatus>(statusKey(workspaceId, sessionId), { type: "busy" });
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, "user-new");
    activity.markRunSubmitted(workspaceId, sessionId, "user-new");

    ingestHistoricalTranscriptPage({
      queryClient,
      workspaceId,
      sessionId,
      rawMessages: rawMessages([
        {
          info: { id: "user-history", role: "user", time: { created: 1 } },
          parts: [{ id: "part-user-history", type: "text", text: "历史 prompt" }],
        },
      ]),
    });

    expect(queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, sessionId))).toEqual({ type: "busy" });
    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation).toBe("user-new");
  });

  test("revert 游标落在旧页内部时同样截断其后消息", () => {
    const queryClient = new QueryClient();

    ingestHistoricalTranscriptPage({
      queryClient,
      workspaceId,
      sessionId,
      rawMessages: rawMessages([
        {
          info: { id: "user-old", role: "user", time: { created: 100 } },
          parts: [{ id: "part-user-old", type: "text", text: "回退点" }],
        },
        {
          info: { id: "user-mid", role: "user", time: { created: 200 } },
          parts: [{ id: "part-user-mid", type: "text", text: "回退点之后" }],
        },
      ]),
      revertMessageId: "user-old",
    });

    const canonical = queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    expect(canonical.map((message) => message.id)).toEqual(["user-old"]);
  });
});
