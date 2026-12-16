// 重试恢复后瞬态诊断气泡的撤回（端到端事件路径）：
// attempt≥3 注入的「网络检测正常(MW103050004)」/掐流归因(MW104032002)气泡，
// 在引擎恢复输出（session.status busy）后应从 transcript 撤回；
// attempt≥10 终局覆写的 MW103050002 不在瞬态集合内，不得被误删；
// 检测在途时引擎已恢复 → 落笔前守卫直接跳过注入，不产生滞留气泡。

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
import {
  noteRetryDiagnosticMessage,
  resetRetryNetworkCheck,
  retryNetworkCheckKey,
  takeRetryDiagnosticMessage,
} from "./retry-network-check";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";

const workspaceId = "workspace-retry-retract";
const sessionId = "session-retry-retract";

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

function statusEvent(status: unknown): OpencodeEvent {
  return {
    type: "session.status",
    properties: { sessionID: sessionId, status },
  } as unknown as OpencodeEvent;
}

function retryStatusEvent(attempt: number): OpencodeEvent {
  return statusEvent({ type: "retry", attempt, message: "fetch failed", next: Date.now() + 2_000 });
}

function busyStatusEvent(): OpencodeEvent {
  return statusEvent({ type: "busy" });
}

function makeLiveEntry() {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, "msg_0123456789abRetryRetractAA");
  activity.markRunSubmitted(workspaceId, sessionId, "msg_0123456789abRetryRetractAA");
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  return entry;
}

async function flushAsync() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function transcript(): UIMessage[] {
  return getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
}

function errorBubble() {
  return transcript().find((message) => message.id === `session-error:${sessionId}`);
}

function errorBubbleCode(): string | null {
  const part = errorBubble()?.parts[0];
  const metadata = part && "providerMetadata" in part
    ? parseMobileWorkErrorMetadata(part.providerMetadata?.mobilework)
    : null;
  return metadata?.code ?? null;
}

describe("重试恢复（busy）后撤回瞬态诊断气泡", () => {
  test("MW103050004「网络检测正常」气泡在恢复后消失", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(3));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW103050004");

    applyEvent(entry, workspaceId, busyStatusEvent());
    expect(errorBubble()).toBeUndefined();
    expect(takeRetryDiagnosticMessage(retryNetworkCheckKey(workspaceId, sessionId))).toBeNull();
    windowHandle?.restore();
    windowHandle = null;
  });

  test("MW104032002 掐流归因气泡同样在恢复后撤回", async () => {
    installBridge([idleOutcome()]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(3));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW104032002");

    applyEvent(entry, workspaceId, busyStatusEvent());
    expect(errorBubble()).toBeUndefined();
    windowHandle?.restore();
    windowHandle = null;
  });

  test("attempt≥10 终局覆写的 MW103050002 不被 busy 撤回", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(3));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW103050004");

    applyEvent(entry, workspaceId, retryStatusEvent(10));
    await flushAsync();
    expect(errorBubbleCode()).toBe("MW103050002");

    applyEvent(entry, workspaceId, busyStatusEvent());
    expect(errorBubbleCode()).toBe("MW103050002");
    windowHandle?.restore();
    windowHandle = null;
  });

  test("检测在途时引擎已恢复 → 落笔前守卫跳过注入，无滞留气泡", async () => {
    installBridge([]);
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, retryStatusEvent(3));
    // 不 flush:检测尚未完成时引擎已恢复 busy,序列被 reset。
    applyEvent(entry, workspaceId, busyStatusEvent());
    await flushAsync();
    expect(errorBubble()).toBeUndefined();
    windowHandle?.restore();
    windowHandle = null;
  });
});

describe("retry-network-check 诊断气泡记录的生命周期", () => {
  const key = retryNetworkCheckKey(workspaceId, sessionId);

  test("take 只返回一次;reset 一并清除", () => {
    noteRetryDiagnosticMessage(key, "session-error:msg_1");
    expect(takeRetryDiagnosticMessage(key)).toBe("session-error:msg_1");
    expect(takeRetryDiagnosticMessage(key)).toBeNull();

    noteRetryDiagnosticMessage(key, "session-error:msg_2");
    resetRetryNetworkCheck(key);
    expect(takeRetryDiagnosticMessage(key)).toBeNull();
  });
});
