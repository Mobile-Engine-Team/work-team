// 「会话失败」卡片与它描述的轮同生共死。
//
// 现场：会话失败 → 点卡片上的「重新发送」。该动作 = 终止 + 撤销本轮（连本轮用户消息
// 一起撤掉）+ 原样重发；引擎在下次提交时清理撤销段，广播 message.removed 删掉本轮
// 的用户与助手消息。渲染层如果只按 id 删引擎消息，挂在助手消息名下的合成错误消息
// （`session-error:<助手消息 id>`）会留下来，变成一张没有宿主轮的孤立报错卡；重发
// 再失败后页面就并排出现两张一模一样的「会话失败」（2026-10-29 现场）。

import { beforeEach, describe, expect, test } from "bun:test";

import type { OpencodeEvent } from "@/app/types";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "../../../../app/types";
import { getReactQueryClient } from "../../../infra/query-client";
import { installLocalStorageMock, type MockHandle } from "../../../../test/helpers/mock-window";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";

const workspaceId = "workspace-error-card-turn";
const sessionId = "session-error-card-turn";
const userId = "msg_user_turn_4";
const assistantId = "msg_assistant_turn_4";

let windowMock: MockHandle;

function sessionErrorEvent(): OpencodeEvent {
  return {
    type: "session.error",
    properties: {
      sessionID: sessionId,
      error: { name: "UnknownError", data: { message: "Invalid max_tokens value" } },
    },
  };
}

function messageRemovedEvent(messageID: string): OpencodeEvent {
  return { type: "message.removed", properties: { sessionID: sessionId, messageID } };
}

function transcriptIds(): string[] {
  return (getReactQueryClient().getQueryData<{ id: string }[]>(transcriptKey(workspaceId, sessionId)) ?? [])
    .map((message) => message.id);
}

function readRecord() {
  return useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId] ?? null;
}

/** 失败的一轮：用户消息 + 出错的助手消息，再由 session.error 生成合成错误消息。 */
function failedTurn() {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, userId);
  activity.markRunSubmitted(workspaceId, sessionId, userId);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  getReactQueryClient().setQueryData(transcriptKey(workspaceId, sessionId), [
    { id: userId, role: "user", parts: [{ type: "text", text: "写一个 md 文件" }] },
    { id: assistantId, role: "assistant", parts: [{ type: "text", text: "开始执行" }] },
  ]);
  applyEvent(entry, workspaceId, sessionErrorEvent());
  return entry;
}

beforeEach(() => {
  windowMock = installLocalStorageMock();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
});

describe("撤销/重新发送删掉出错轮", () => {
  test("助手消息被删时，挂在它名下的合成错误卡片与会话错误一起撤掉", () => {
    const entry = failedTurn();
    expect(transcriptIds()).toContain(`${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${assistantId}`);
    expect(readRecord()?.errorActive).toBe(true);

    applyEvent(entry, workspaceId, messageRemovedEvent(assistantId));

    expect(transcriptIds()).toEqual([userId]);
    // 卡片没了，驱动它的会话错误也必须撤：否则它会退回 trailingStatus，
    // 挂到上一条助手消息末尾继续显示。
    expect(readRecord()?.errorActive).toBe(false);
    expect(useSessionActivityStore.getState().getSessionError(workspaceId, sessionId)).toBeNull();
  });

  test("删掉的是别的消息：卡片与会话错误原样保留", () => {
    const entry = failedTurn();

    applyEvent(entry, workspaceId, messageRemovedEvent("msg_unrelated"));

    expect(transcriptIds()).toContain(`${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${assistantId}`);
    expect(readRecord()?.errorActive).toBe(true);
  });

  test("用户消息被删不会顺带删掉本轮的错误卡片（卡片挂在助手消息名下）", () => {
    const entry = failedTurn();

    applyEvent(entry, workspaceId, messageRemovedEvent(userId));

    expect(transcriptIds()).toContain(`${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${assistantId}`);
    // 卡片还在，会话错误不能被撤掉，否则卡片失去动作与文案来源。
    expect(readRecord()?.errorActive).toBe(true);
  });
});
