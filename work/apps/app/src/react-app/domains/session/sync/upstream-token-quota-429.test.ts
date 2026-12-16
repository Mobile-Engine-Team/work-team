// 网关额度类 429（Remaining Quantity / 额度不足措辞）不再触发积分闸门：
// 既不 markExceeded 弹限额横幅、也不 abort 会话，按普通上游错误走标准
// 重试（retry 卡）与错误卡（providerAuthQuotaExhausted）呈现。
// 唯一的拦截条件是余额接口返回成功（HTTP 200 且业务 code 200）且余额 <= 0，
// 由发送前预检（token-quota-preflight）负责，事件流内不做任何额度判定。

import { beforeEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import type { OpencodeEvent } from "@/app/types";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types";
import {
  installLocalStorageMock,
} from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { sessionModelOverridesKey } from "@/react-app/kernel/model-config";
import { useSessionActivityStore } from "../status/session-activity-store";
import { useTokenQuotaStore } from "../status/token-quota-store";
import { applyEvent } from "./event-router";
import { resetRetryNetworkCheck, retryNetworkCheckKey } from "./retry-network-check";
import { makeSyncEntry } from "./sync-registry";
import { statusKey, transcriptKey } from "./sync-types";

const workspaceId = "workspace-quota-429";
const sessionId = "session-quota-429";

installLocalStorageMock();

async function flushQuotaAsync() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

beforeEach(async () => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  useTokenQuotaStore.setState({
    exceeded: false,
    bannerVisible: false,
    bannerDismissed: false,
    sessionId: null,
  });
  getReactQueryClient().clear();
  resetRetryNetworkCheck(retryNetworkCheckKey(workspaceId, sessionId));
  window.localStorage.removeItem(sessionModelOverridesKey(workspaceId));
});

function makeLiveEntry() {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, "msg_0123456789abQuota429AAAAAA");
  return entry;
}

function quotaRetryEvent(attempt = 1): OpencodeEvent {
  return {
    type: "session.status",
    properties: {
      sessionID: sessionId,
      status: {
        type: "retry",
        attempt,
        message: "Too Many Requests: Too Many Requests, Current Remaining Quantity Only -24382",
        next: Date.now() + 2_000,
      },
    },
  } as unknown as OpencodeEvent;
}

function plainRetryEvent(attempt = 1): OpencodeEvent {
  return {
    type: "session.status",
    properties: {
      sessionID: sessionId,
      status: {
        type: "retry",
        attempt,
        message: "fetch failed",
        next: Date.now() + 2_000,
      },
    },
  } as unknown as OpencodeEvent;
}

function quotaSessionErrorEvent(): OpencodeEvent {
  return {
    type: "session.error",
    properties: {
      sessionID: sessionId,
      error: {
        name: "AI_APICallError",
        data: {
          message: "Too Many Requests",
          statusCode: 429,
          responseBody: "{\"error\":\"Too Many Requests, Current Remaining Quantity Only -24382 \"}",
        },
      },
    },
  } as unknown as OpencodeEvent;
}

describe("网关额度 429 不再触发积分闸门", () => {
  test("retry.status.message 含 Remaining Quantity → 不拦截，状态保持 retry", async () => {
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, quotaRetryEvent(1));
    await flushQuotaAsync();

    const quota = useTokenQuotaStore.getState();
    expect(quota.exceeded).toBe(false);
    expect(quota.bannerVisible).toBe(false);
    expect(quota.sessionId).toBe(null);

    const status = getReactQueryClient().getQueryData(statusKey(workspaceId, sessionId)) as { type?: string } | undefined;
    expect(status?.type).toBe("retry");
  });

  test("session.error + responseBody Remaining Quantity → 不拦截，走标准错误卡", async () => {
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, quotaSessionErrorEvent());
    await flushQuotaAsync();

    const quota = useTokenQuotaStore.getState();
    expect(quota.exceeded).toBe(false);
    expect(quota.bannerVisible).toBe(false);

    const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    expect(transcript.some((m) => m.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX))).toBe(true);
  });

  test("普通 retry（无额度措辞）不触发限额横幅", async () => {
    const entry = makeLiveEntry();
    applyEvent(entry, workspaceId, plainRetryEvent(1));
    await flushQuotaAsync();

    expect(useTokenQuotaStore.getState().exceeded).toBe(false);
    const status = getReactQueryClient().getQueryData(statusKey(workspaceId, sessionId)) as { type?: string } | undefined;
    expect(status?.type).toBe("retry");
  });
});
