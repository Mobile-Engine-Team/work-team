import { describe, expect, test } from "bun:test";

import { deriveSessionRuntimePresentation } from "./session-runtime-state";

describe("deriveSessionRuntimePresentation", () => {
  test("本地发送优先呈现 submitted", () => {
    expect(deriveSessionRuntimePresentation({
      activityStatus: "idle",
      liveStatus: { type: "idle" },
      sending: true,
    })).toEqual({
      activityRunning: false,
      chatStreaming: true,
      threadStatus: "submitted",
    });
  });

  test("retry 与 activity 归一化为单一运行中读模型", () => {
    expect(deriveSessionRuntimePresentation({
      activityStatus: "thinking",
      liveStatus: { type: "retry", attempt: 1, message: "retry", next: 1 },
      sending: false,
    })).toEqual({
      activityRunning: true,
      chatStreaming: true,
      threadStatus: "retrying",
    });
  });

  test("恢复判定本轮已中断时不再呈现运行中", () => {
    expect(deriveSessionRuntimePresentation({
      activityStatus: "responding",
      liveStatus: { type: "idle" },
      sending: false,
      recovery: { phase: "paused", pauseReason: "interrupted" },
    })).toEqual({
      activityRunning: false,
      chatStreaming: false,
      threadStatus: "ready",
    });
  });

  test("续跑中的暂停/重连仍是运行中", () => {
    expect(deriveSessionRuntimePresentation({
      activityStatus: "responding",
      liveStatus: { type: "idle" },
      sending: false,
      recovery: { phase: "reconnecting", pauseReason: null },
    })).toEqual({
      activityRunning: true,
      chatStreaming: true,
      threadStatus: "streaming",
    });
  });

  test("权限等待的 paused 不算中断", () => {
    expect(deriveSessionRuntimePresentation({
      activityStatus: "responding",
      liveStatus: { type: "idle" },
      sending: false,
      recovery: { phase: "paused", pauseReason: "permission" },
    })).toEqual({
      activityRunning: true,
      chatStreaming: true,
      threadStatus: "streaming",
    });
  });

  test("waiting 不伪装成流式输出但仍保持 streaming", () => {
    expect(deriveSessionRuntimePresentation({
      activityStatus: "waiting",
      liveStatus: { type: "idle" },
      sending: false,
    })).toEqual({
      activityRunning: false,
      chatStreaming: false,
      threadStatus: "streaming",
    });
  });

  // 子会话视图统一走本读模型前，曾把裸 busy 直接 OR 进 streaming，绕过了 halted
  // 判定 —— 这条锁定合并后的口径：恢复说「本轮到此为止」时，busy 也不能翻盘。
  test("halted recovery 下裸 busy 状态也不再呈现运行中", () => {
    expect(deriveSessionRuntimePresentation({
      activityStatus: "responding",
      liveStatus: { type: "busy" },
      sending: false,
      recovery: { phase: "paused", pauseReason: "interrupted" },
    })).toEqual({
      activityRunning: false,
      chatStreaming: false,
      threadStatus: "ready",
    });
  });

  test("无网 gate 已置位时 retry/thinking 不再呈现运行中", () => {
    expect(deriveSessionRuntimePresentation({
      activityStatus: "thinking",
      liveStatus: { type: "retry", attempt: 3, message: "retry", next: 1 },
      sending: false,
      retryNetworkGate: { target: "http://office.test", checkedAt: 1 },
    })).toEqual({
      activityRunning: false,
      chatStreaming: false,
      threadStatus: "ready",
    });
  });
});
