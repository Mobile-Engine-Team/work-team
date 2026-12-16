import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import type { OpencodeEvent } from "@/app/types";
import {
  resetSessionDirectoryRegistry,
  resolveSessionDirectory,
} from "@/app/lib/session-directory-registry";
import {
  registerSessionParent,
  resetSessionParentRegistry,
  resolveSessionParent,
} from "@/app/lib/session-parent-registry";
import {
  installLocalStorageMock,
  type LocalStorageMockHandle,
} from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { useSessionRecoveryStore } from "../status/session-recovery-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey, type SyncOptions } from "./sync-types";

const workspaceId = "workspace-session-discovery";
const sessionId = "session-external-root";
const directory = "/workspace/external-task";

let windowHandle: LocalStorageMockHandle;

beforeEach(() => {
  windowHandle = installLocalStorageMock();
  getReactQueryClient().clear();
  resetSessionDirectoryRegistry();
  resetSessionParentRegistry();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  useSessionRecoveryStore.getState().reset();
});

afterEach(() => {
  getReactQueryClient().clear();
  resetSessionDirectoryRegistry();
  resetSessionParentRegistry();
  windowHandle.restore();
});

function captureUpdates(scope = workspaceId) {
  const updates: Parameters<NonNullable<SyncOptions["onSessionUpdated"]>>[0][] = [];
  const entry = makeSyncEntry({
    workspaceId: scope,
    baseUrl: "http://127.0.0.1:1",
    onSessionUpdated: (update) => { updates.push(update); },
  });
  return { entry, updates };
}

function sessionEvent(type: string, info: Record<string, unknown>): OpencodeEvent {
  return { type, properties: { info } };
}

function userMessageEvents(): OpencodeEvent[] {
  return [
    {
      type: "message.updated",
      properties: {
        info: { id: "msg_discovery_user", sessionID: sessionId, role: "user", time: { created: 1 } },
      },
    },
    {
      type: "message.part.updated",
      properties: {
        part: {
          id: "prt_discovery_user",
          sessionID: sessionId,
          messageID: "msg_discovery_user",
          type: "text",
          text: "同步回归消息",
        },
      },
    },
  ];
}

describe("当前工作区的外部根会话发现", () => {
  test("未跟踪的 session.created 通知既有监听并登记目录，不自动跟踪正文", () => {
    const { entry, updates } = captureUpdates();
    const info = { id: sessionId, directory, title: "手机创建的任务" };

    applyEvent(entry, workspaceId, sessionEvent("session.created", info));

    expect(updates).toEqual([{ sessionId, info }]);
    expect(updates[0]?.info).toBe(info);
    expect(resolveSessionDirectory(workspaceId, sessionId)).toBe(directory);
    expect(entry.trackedSessionRefs.has(sessionId)).toBe(false);
  });

  test("错过 created 后，未跟踪根会话的 updated 仍通知列表消费方", () => {
    const { entry, updates } = captureUpdates();
    const info = { id: sessionId, directory, title: "外部更新的任务" };

    applyEvent(entry, workspaceId, sessionEvent("session.updated", info));

    expect(updates).toEqual([{ sessionId, info }]);
    expect(resolveSessionDirectory(workspaceId, sessionId)).toBe(directory);
  });

  test("properties.sessionID 的既有身份解析保持兼容", () => {
    const { entry, updates } = captureUpdates();
    const info = { directory, title: "更新后的标题" };

    applyEvent(entry, workspaceId, {
      type: "session.updated",
      properties: { sessionID: sessionId, info },
    });

    expect(updates).toEqual([{ sessionId, info }]);
  });

  for (const type of ["session.created", "session.updated"]) {
    test(`${type} 的未跟踪子会话只登记归属，不通知根列表发现`, () => {
      const { entry, updates } = captureUpdates();
      const info = { id: "session-child", parentID: sessionId, directory };

      applyEvent(entry, workspaceId, sessionEvent(type, info));

      expect(updates).toEqual([]);
      expect(resolveSessionParent(workspaceId, info.id)).toBe(sessionId);
      expect(resolveSessionDirectory(workspaceId, info.id)).toBe(directory);
    });
  }

  test("已登记的子会话后续省略 parentID，也不会被当作根会话发现", () => {
    const { entry, updates } = captureUpdates();
    applyEvent(entry, workspaceId, sessionEvent("session.created", {
      id: "session-child", parentID: sessionId, directory,
    }));
    applyEvent(entry, workspaceId, sessionEvent("session.updated", {
      id: "session-child", directory, title: "子会话新标题",
    }));

    expect(updates).toEqual([]);
    expect(resolveSessionParent(workspaceId, "session-child")).toBe(sessionId);
  });

  test("父子关系按工作区隔离，同名根会话仍可发现", () => {
    registerSessionParent("workspace-other", sessionId, "session-parent-other");
    const { entry, updates } = captureUpdates();
    const info = { id: sessionId, directory };

    applyEvent(entry, workspaceId, sessionEvent("session.updated", info));

    expect(updates).toEqual([{ sessionId, info }]);
  });

  test("已跟踪根会话的元数据仍按原对象通知一次", () => {
    const { entry, updates } = captureUpdates();
    entry.trackedSessionRefs.set(sessionId, 1);
    const info = { id: sessionId, title: "已有任务的新标题", directory };

    applyEvent(entry, workspaceId, sessionEvent("session.updated", info));

    expect(updates).toEqual([{ sessionId, info }]);
    expect(updates[0]?.info).toBe(info);
  });

  test("已跟踪子会话仍保留既有 updated 元数据通知，不新增 created 发现", () => {
    const { entry, updates } = captureUpdates();
    entry.trackedSessionRefs.set("session-child", 1);
    const info = { id: "session-child", parentID: sessionId, directory };

    applyEvent(entry, workspaceId, sessionEvent("session.created", info));
    expect(updates).toEqual([]);
    applyEvent(entry, workspaceId, sessionEvent("session.updated", info));

    expect(updates).toEqual([{ sessionId: info.id, info }]);
  });

  test("发现未跟踪会话不会打开正文门禁，原跟踪会话仍接收正文", () => {
    const { entry } = captureUpdates();
    applyEvent(entry, workspaceId, sessionEvent("session.created", { id: sessionId, directory }));
    for (const event of userMessageEvents()) applyEvent(entry, workspaceId, event);

    expect(getReactQueryClient().getQueryData(transcriptKey(workspaceId, sessionId))).toBeUndefined();
    expect(entry.trackedSessionRefs.has(sessionId)).toBe(false);

    entry.trackedSessionRefs.set(sessionId, 1);
    for (const event of userMessageEvents()) applyEvent(entry, workspaceId, event);
    const messages = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId));
    expect(messages).toHaveLength(1);
    expect(messages?.[0]?.role).toBe("user");
    expect(messages?.[0]?.parts).toEqual([{
      type: "text",
      text: "同步回归消息",
      state: "done",
      providerMetadata: { opencode: { partId: "prt_discovery_user" } },
    }]);
  });

  test("非法发现载荷安全忽略，不调用列表监听", () => {
    const { entry, updates } = captureUpdates();
    const invalidProperties: unknown[] = [
      undefined, null, "invalid", 1, [], {},
      { info: null }, { info: "invalid" }, { info: {} },
      { info: { id: 1 } }, { info: { id: "" } },
      { sessionID: sessionId, info: [] },
    ];
    for (const type of ["session.created", "session.updated"]) {
      for (const properties of invalidProperties) {
        expect(() => applyEvent(entry, workspaceId, { type, properties })).not.toThrow();
      }
    }
    expect(updates).toEqual([]);
  });
});
