// 重试风暴的掐流归因（端到端事件路径）：
// attempt≥3 网络可达但 proxy 有 idle-timeout 结局 → MW104032002 引导气泡；
// attempt≥5 硬上限 → 死流归因优先，其次按 retry 原文还原 429 身份（额度 / TPM / RPM），
// 最后维持 MW103050002；abort 后的 MessageAbortedError 不得覆盖已落地的终局卡；
// 无桌面桥（web）→ 两条路径都回落到既有通用呈现，行为不劣化。

import { beforeEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import type { OpencodeEvent } from "@/app/types";
import {
  installLocalStorageMock,
  type LocalStorageMockHandle,
} from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { parseMobileWorkErrorMetadata } from "../../shared/errors/mobilework-error";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applyEvent } from "./event-router";
import { resetRetryNetworkCheck, retryNetworkCheckKey } from "./retry-network-check";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";

const workspaceId = "workspace-retry-attribution";
const sessionId = "session-retry-attribution";

// 模块级先装一份基础替身（import 链上的模块可能在加载期触碰 window/localStorage），
// 各用例再经 installBridge 覆盖带 __MOBILEWORK_ELECTRON__ 的版本。
installLocalStorageMock();

let windowHandle: LocalStorageMockHandle | null = null;

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
  resetRetryNetworkCheck(retryNetworkCheckKey(workspaceId, sessionId));
});

function installBridge(outcomes: unknown[] | null) {
  windowHandle?.restore();
  windowHandle = installLocalStorageMock({
    __MOBILEWORK_ELECTRON__: {
      invokeDesktop: (command: string) => {
        if (command === "officeNetworkCheck") {
          return Promise.resolve({ reachable: true, target: "http://gateway.internal" });
        }
        if (command === "internetNetworkCheck") {
          return Promise.resolve({ reachable: true, target: "http://www.msftconnecttest.com/connecttest.txt" });
        }
        if (command === "modelProxyStreamOutcomes") return Promise.resolve({ outcomes: outcomes ?? [] });
        return Promise.resolve(null);
      },
    },
  });
}

function idleOutcome(finishedAt = Date.now()) {
  return {
    providerId: "juzhi",
    host: "gateway.internal",
    reason: "idle-timeout",
    bytes: 64,
    durationMs: 180_000,
    finishedAt,
  };
}

function retryStatusEvent(attempt: number, message = "fetch failed"): OpencodeEvent {
  return {
    type: "session.status",
    properties: {
      sessionID: sessionId,
      status: { type: "retry", attempt, message, next: Date.now() + 2_000 },
    },
  } as unknown as OpencodeEvent;
}

/** 引擎收到 abort 后回的终态事件；没有中止原因时会被判成 A4「执行已中断」。 */
function abortedSessionErrorEvent(): OpencodeEvent {
  return {
    type: "session.error",
    properties: {
      sessionID: sessionId,
      error: { name: "MessageAbortedError", data: { message: "Aborted" } },
    },
  } as unknown as OpencodeEvent;
}

function makeLiveEntry() {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, "msg_0123456789abRetryAttribAAA");
  activity.markRunSubmitted(workspaceId, sessionId, "msg_0123456789abRetryAttribAAA");
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  return entry;
}

async function flushAsync() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function errorBubble() {
  const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
  const bubble = transcript.find((message) => message.id === `session-error:${sessionId}`);
  const part = bubble?.parts[0];
  return part && "providerMetadata" in part
    ? parseMobileWorkErrorMetadata(part.providerMetadata?.mobilework)
    : null;
}

function errorBubbleCode(): string | null {
  return errorBubble()?.code ?? null;
}

describe("重试阈值（attempt≥3）网络可达时的掐流归因", () => {
  test("proxy 有 idle-timeout 结局 → MW104032002 引导气泡替换泛泛提示", async () => {
    installBridge([idleOutcome()]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(1));
    applyEvent(entry, workspaceId, retryStatusEvent(2));
    applyEvent(entry, workspaceId, retryStatusEvent(3));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW104032002");
    windowHandle?.restore();
    windowHandle = null;
  });

  test("proxy 无 idle-timeout 结局 → 维持 MW103050004（可能是上游故障）", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(3));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW103050004");
    windowHandle?.restore();
    windowHandle = null;
  });
});

describe("重试硬上限（attempt≥10）的呈现分流", () => {
  test("命中掐流归因 → MW104032002", async () => {
    installBridge([idleOutcome()]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(10));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW104032002");
    windowHandle?.restore();
    windowHandle = null;
  });

  test("无掐流结局 → 维持 MW103050002（连接重试失败）", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(10));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW103050002");
    windowHandle?.restore();
    windowHandle = null;
  });

  test("无桌面桥（web 运行时）→ fail-open 到 MW103050002", async () => {
    windowHandle?.restore();
    windowHandle = installLocalStorageMock();
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(10));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW103050002");
    windowHandle?.restore();
    windowHandle = null;
  });
});

describe("重试耗尽时按 retry 状态原文还原 429 身份", () => {
  test("TPM 原文 → MW100033002「模型用量超限」，随后 AbortError 不覆盖", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(5, "请求已超过帐户模型 TPM (Tokens Per Minute) 限制,请稍后重试"));
    await flushAsync();
    const metadata = errorBubble();
    expect(metadata?.code).toBe("MW100033002");
    expect(metadata?.title).toBe("模型用量超限");
    expect(metadata?.httpStatus).toBe(429);

    // 客户端 abort 后引擎回 MessageAbortedError：终局卡已由客户端写好，不得覆盖成 A4。
    applyEvent(entry, workspaceId, abortedSessionErrorEvent());
    await flushAsync();
    expect(errorBubble()?.code).toBe("MW100033002");
    windowHandle?.restore();
    windowHandle = null;
  });

  test("RPM 原文 → MW100033003「模型请求超限」", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(5, "请求已超过帐户模型 RPM (Requests Per Minute) 限制,请稍后重试"));
    await flushAsync();
    const metadata = errorBubble();
    expect(metadata?.code).toBe("MW100033003");
    expect(metadata?.title).toBe("模型请求超限");
    windowHandle?.restore();
    windowHandle = null;
  });

  test("额度耗尽原文 → MW101050009，不误报成 TPM/RPM", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(5, "当前剩余 token 额度不足，请求已被限制"));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW101050009");
    windowHandle?.restore();
    windowHandle = null;
  });

  test("retry 原文识别不出限流 → 维持 MW103050002", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(5, "upstream connect error"));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW103050002");
    windowHandle?.restore();
    windowHandle = null;
  });
});
