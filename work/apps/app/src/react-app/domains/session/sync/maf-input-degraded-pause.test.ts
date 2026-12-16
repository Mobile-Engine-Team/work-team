// 插件侧输入降级（MAF 服务不可用，静默重试耗尽后 fail-close throw degraded 话术）→
// 渲染层进入连接暂停流程的契约。
//
// 背景：输入面审核收敛到插件后（删除渲染层发送前预检），渲染层没有自己的输入
// 送检通道能感知 MAF 服务状态；degraded 拒答是唯一信号。这里钉住：识别到
// degraded 话术 → setPhase("timeout") + 后台自动恢复探活（横幅出现），而
// violation（违规拒答）不进暂停流程——服务明明是通的。

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { OpencodeEvent } from "@/app/types";
import { getReactQueryClient } from "../../../infra/query-client";
import { installLocalStorageMock, type MockHandle } from "../../../../test/helpers/mock-window";
import {
  getMafConnectionPhase,
  isMafSidebarFailure,
  useMafConnectionStore,
} from "../maf/maf-connection-store";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";

const workspaceId = "workspace-maf-degraded";
const sessionId = "session-maf-degraded";
const generation = "msg_2123456789abABCDEFGHIJKLMN";

const DEGRADED = "安全合规检测服务暂时不可用，已暂停本次内容展示，请稍后重试。";
const REFUSAL = "您好，这个问题我暂时无法回答，换个话题聊聊吧";

let windowMock: MockHandle;

function degradedErrorEvent(): OpencodeEvent {
  return {
    type: "session.error",
    properties: {
      sessionID: sessionId,
      error: {
        name: "UnknownError",
        data: { message: `Error: ${DEGRADED}\n    at Plugin.trigger` },
      },
    },
  };
}

function refusalErrorEvent(): OpencodeEvent {
  return {
    type: "session.error",
    properties: {
      sessionID: sessionId,
      error: {
        name: "UnknownError",
        data: { message: `Error: ${REFUSAL}\n    at Plugin.trigger` },
      },
    },
  };
}

function makeEntry() {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  getReactQueryClient().setQueryData(transcriptKey(workspaceId, sessionId), [{
    id: generation,
    role: "user",
    parts: [{ type: "text", text: "帮我写一份周报" }],
  }]);
  return entry;
}

beforeEach(() => {
  windowMock = installLocalStorageMock();
  useMafConnectionStore.setState({ phases: {}, bypassed: {}, degradedSessions: {} });
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
});

afterEach(() => {
  // 收掉 scheduleRecovery 起的后台探活环，避免跨用例泄漏定时器。
  useMafConnectionStore.getState().cancelRecovery(workspaceId, sessionId);
  windowMock.restore();
});

describe("插件输入降级 → 连接暂停流程", () => {
  test("degraded 话术：进入 timeout 暂停相位（横幅出现），侧栏按执行失败计入", () => {
    const entry = makeEntry();
    applyEvent(entry, workspaceId, degradedErrorEvent());

    expect(getMafConnectionPhase(workspaceId, sessionId)).toBe("timeout");
    expect(isMafSidebarFailure(workspaceId, sessionId)).toBe(true);
  });

  test("violation 拒答话术：服务是通的，不进暂停流程", () => {
    const entry = makeEntry();
    applyEvent(entry, workspaceId, refusalErrorEvent());

    expect(getMafConnectionPhase(workspaceId, sessionId)).toBeNull();
    // 拒答留痕仍在（侧栏执行失败由 recordMafRefusal 路径承担）。
    expect(isMafSidebarFailure(workspaceId, sessionId)).toBe(true);
  });

  test("已在暂停流程中（用户正在重连）：degraded 不把状态打回 timeout", () => {
    const entry = makeEntry();
    useMafConnectionStore.getState().setPhase(workspaceId, sessionId, "reconnecting");

    applyEvent(entry, workspaceId, degradedErrorEvent());

    expect(getMafConnectionPhase(workspaceId, sessionId)).toBe("reconnecting");
  });
});
