// 引擎附件读取失败（read-miss）→ 会话不被标失败、继续执行的契约。
//
// 背景：opencode v1.16.x 在创建用户消息时读取 file part 失败（典型成因：正文路径
// 带空格被截断，如 `D:\0 RPA产品运营\…` 被截成 `D:\0`），发布 session.error 后会把
// 「Read tool failed…」合成文本注入对话并继续本轮，模型拿「Did you mean」建议自行
// 恢复。渲染层若按普通 session.error 处置（setError + 永久失败卡片），会出现
// 「会话失败」与「执行中」并存的分裂状态（2026-09-30 ck-20260820-1033 现场）。
// 这里钉住：read-miss 特征的 session.error 不终结 run、不插失败卡片；其余未知错误
// 仍走原失败路径。

import { beforeEach, describe, expect, test } from "bun:test";

import type { OpencodeEvent } from "@/app/types";
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "../../../../app/types";
import { getReactQueryClient } from "../../../infra/query-client";
import { installLocalStorageMock, type MockHandle } from "../../../../test/helpers/mock-window";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";

const workspaceId = "workspace-attachment-read-miss";
const sessionId = "session-attachment-read-miss";
const generation = "msg_3123456789abABCDEFGHIJKLMN";

let windowMock: MockHandle;

function readMissErrorEvent(): OpencodeEvent {
  return {
    type: "session.error",
    properties: {
      sessionID: sessionId,
      error: {
        name: "UnknownError",
        data: {
          message: "File not found: D:\\0\n\nDid you mean one of these?\nD:\\0 RPA产品运营\nD:\\0 接口工作",
        },
      },
    },
  };
}

function unknownErrorEvent(): OpencodeEvent {
  return {
    type: "session.error",
    properties: {
      sessionID: sessionId,
      error: {
        name: "UnknownError",
        data: { message: "Provider burst into flames" },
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
    parts: [{ type: "text", text: "D:\\0 RPA产品运营\\数据 完成党建会议记录生成" }],
  }]);
  return entry;
}

function activityRecord() {
  return useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId] ?? null;
}

beforeEach(() => {
  windowMock = installLocalStorageMock();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
});

describe("附件读取失败不终结会话", () => {
  test("read-miss 的 session.error：run 继续执行，不插失败卡片", () => {
    const entry = makeEntry();
    applyEvent(entry, workspaceId, readMissErrorEvent());

    const record = activityRecord();
    expect(record).not.toBeNull();
    // 引擎继续本轮：run 不被打回 idle，也没有 errorActive。
    expect(record?.run.phase).not.toBe("idle");
    expect(record?.errorActive).toBe(false);
    const transcript = getReactQueryClient().getQueryData<{ id: string }[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    expect(transcript.some((message) => message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX))).toBe(false);
  });

  test("未知错误的 session.error：仍走失败路径（run 归 idle + 失败卡片）", () => {
    const entry = makeEntry();
    applyEvent(entry, workspaceId, unknownErrorEvent());

    const record = activityRecord();
    expect(record?.run.phase).toBe("idle");
    expect(record?.errorActive).toBe(true);
    const transcript = getReactQueryClient().getQueryData<{ id: string }[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    expect(transcript.some((message) => message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX))).toBe(true);
  });
});
