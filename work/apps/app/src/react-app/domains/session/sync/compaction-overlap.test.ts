// 压缩进行态与完成态不得同屏 —— 端到端接线（event-router → activity-store → transcript）。
//
// 事故形态：引擎（opencode session/compaction.ts）在压缩**开始时**就创建并发布
// summary 消息壳（summary: true、只有 time.created），摘要生成可达十几秒，完成时才
// 补 time.completed / finish。若按「转录里存在 summary 消息」渲染「上下文已整理」，
// 它会与 run 状态机驱动的「正在整理上下文」同屏整个生成窗口。
//
// 这里锁住两条不变量：
//   1. summary 壳帧不清压缩态、不打 compacted 标记；完成帧同帧结束压缩态并打标记。
//   2. 压缩自身撞超限（compacting 中再收到 overflow error）是压缩失败，必须落常规
//      错误路径——引擎不会再发 compaction.ended，吞掉就是永久「正在整理」。

import { beforeEach, describe, expect, test } from "bun:test";

import { getReactQueryClient } from "../../../infra/query-client";
import type { OpencodeEvent } from "@/app/types";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";
import type { UIMessage } from "ai";
import { installLocalStorageMock } from "../../../../test/helpers/mock-window";

// 同 stale-run-settlement.test.ts：message.updated 顺路经 metrics-recorder 写
// localStorage（web 回退分支），bun 测试环境用统一 mock 助手补一个内存实现。
installLocalStorageMock();

const workspaceId = "workspace-compaction-overlap";
const sessionId = "session-compaction-overlap";
const generation = "msg_0123456789abCompactAAAAAAA";

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
});

function startRun() {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  return entry;
}

const compactionStarted: OpencodeEvent = {
  type: "session.next.compaction.started",
  properties: { sessionID: sessionId, reason: "auto" },
} as unknown as OpencodeEvent;

function summaryFrame(completed: boolean): OpencodeEvent {
  return {
    type: "message.updated",
    properties: {
      info: {
        id: "msg_summary_1",
        role: "assistant",
        sessionID: sessionId,
        parentID: generation,
        summary: true,
        time: completed ? { created: 100, completed: 200 } : { created: 100 },
        ...(completed ? { finish: "stop" } : {}),
      },
    },
  } as unknown as OpencodeEvent;
}

const overflowError: OpencodeEvent = {
  type: "session.error",
  properties: {
    sessionID: sessionId,
    // 压缩失败时 session.error 携带的是上游 provider 的超限措辞（与主 run 超限同形），
    // 引擎自己那句 "too large to compact" 只落在 summary 消息的 error 字段上。
    error: { name: "ContextOverflowError", data: { message: "prompt is too long: 210000 tokens > 204800 maximum" } },
  },
} as unknown as OpencodeEvent;

function transcriptMetadata(): Record<string, unknown> | undefined {
  const messages = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
  const summary = messages.find((message) => message.id === "msg_summary_1");
  const metadata = summary?.metadata;
  if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) return undefined;
  return metadata.opencode as Record<string, unknown>;
}

describe("压缩进行态 / 完成态互斥", () => {
  test("手动压缩无需普通 prompt generation，进行中与完成后均可正确退出", () => {
    const activity = useSessionActivityStore.getState();
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
    activity.beginCompaction(workspaceId, sessionId, "manual");
    expect(activity.getStatus(workspaceId, sessionId)).toBe("compacting");
    expect(activity.getCompaction(workspaceId, sessionId)).toEqual({ reason: "manual", startedAt: expect.any(Number) });
    expect(activity.getRun(workspaceId, sessionId).generation).toBeNull();
    activity.endCompaction(workspaceId, sessionId);
    activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
    expect(activity.getStatus(workspaceId, sessionId)).toBe("idle");
    expect(activity.getCompaction(workspaceId, sessionId)).toBeNull();
  });
  test("summary 壳帧：不清压缩态、不打 compacted 标记", () => {
    const entry = startRun();
    applyEvent(entry, workspaceId, compactionStarted);
    expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("compacting");

    applyEvent(entry, workspaceId, summaryFrame(false));

    expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("compacting");
    const opencode = transcriptMetadata();
    expect(opencode?.summary).toBe(true);
    expect(opencode?.compacted).toBeUndefined();
  });

  test("summary 完成帧：同帧结束压缩态并打 compacted 标记", () => {
    const entry = startRun();
    applyEvent(entry, workspaceId, compactionStarted);
    applyEvent(entry, workspaceId, summaryFrame(false));
    applyEvent(entry, workspaceId, summaryFrame(true));

    expect(useSessionActivityStore.getState().getCompaction(workspaceId, sessionId)).toBeNull();
    expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).not.toBe("compacting");
    expect(transcriptMetadata()?.compacted).toBe(true);
  });

  test("compaction.ended 仍是幂等结束信号（完成帧之后的冗余事件不出错）", () => {
    const entry = startRun();
    applyEvent(entry, workspaceId, compactionStarted);
    applyEvent(entry, workspaceId, summaryFrame(true));
    applyEvent(entry, workspaceId, {
      type: "session.next.compaction.ended",
      properties: { sessionID: sessionId },
    } as unknown as OpencodeEvent);

    expect(useSessionActivityStore.getState().getCompaction(workspaceId, sessionId)).toBeNull();
  });
});

describe("压缩自身撞超限 = 压缩失败", () => {
  test("主 run 撞超限（未在压缩中）→ 转入压缩态，不当失败（既有行为回归锁）", () => {
    const entry = startRun();
    applyEvent(entry, workspaceId, overflowError);

    const state = useSessionActivityStore.getState();
    expect(state.getStatus(workspaceId, sessionId)).toBe("compacting");
    expect(state.getSessionError(workspaceId, sessionId)).toBeNull();
  });

  test("压缩中再撞超限 → 落常规错误路径：压缩态清除、错误可见", () => {
    const entry = startRun();
    applyEvent(entry, workspaceId, compactionStarted);
    expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("compacting");

    applyEvent(entry, workspaceId, overflowError);

    const state = useSessionActivityStore.getState();
    expect(state.getCompaction(workspaceId, sessionId)).toBeNull();
    expect(state.getStatus(workspaceId, sessionId)).toBe("error");
    expect(state.getSessionError(workspaceId, sessionId)).toBeTruthy();
  });
});
