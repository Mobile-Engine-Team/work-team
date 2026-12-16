import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { installLocalStorageMock } from "@/test/helpers/mock-window";

import {
  clearSessionAbortReason,
  consumeSessionAbortPresented,
  forgetStoppedTurns,
  markSessionAbortPresented,
  markSessionAbortReason,
  readInterventionTurns,
  readSessionAbortReason,
  readUserStoppedTurns,
} from "./session-abort-reason";

const workspaceId = "ws-abort";
const sessionId = "session-abort";

describe("中止原因与「卡已呈现」标记", () => {
  let restoreStorage: (() => void) | undefined;

  beforeEach(() => {
    restoreStorage?.();
    restoreStorage = installLocalStorageMock().restore;
    clearSessionAbortReason(workspaceId, sessionId);
  });

  afterEach(() => {
    restoreStorage?.();
    restoreStorage = undefined;
  });

  test("已呈现标记是一次性的：看门狗 abort 后只吞掉一条 AbortError", () => {
    markSessionAbortPresented(workspaceId, sessionId);
    expect(consumeSessionAbortPresented(workspaceId, sessionId)).toBe(true);
    expect(consumeSessionAbortPresented(workspaceId, sessionId)).toBe(false);
  });

  test("新的主动停止清掉残留的已呈现标记，避免下一次停止被吞", () => {
    markSessionAbortPresented(workspaceId, sessionId);
    markSessionAbortReason(workspaceId, sessionId, "user-stop");
    expect(consumeSessionAbortPresented(workspaceId, sessionId)).toBe(false);
    expect(readSessionAbortReason(workspaceId, sessionId)).toBe("user-stop");
  });

  test("新一轮开始同时清原因与标记", () => {
    markSessionAbortReason(workspaceId, sessionId, "permission-timeout");
    markSessionAbortPresented(workspaceId, sessionId);
    clearSessionAbortReason(workspaceId, sessionId);
    expect(readSessionAbortReason(workspaceId, sessionId)).toBeNull();
    expect(consumeSessionAbortPresented(workspaceId, sessionId)).toBe(false);
  });

  test("普通停止轮次写入用户停止账本，不进入人工介入账本", () => {
    markSessionAbortReason(workspaceId, sessionId, "user-stop", { generation: "msg_user_stop" });
    expect(readUserStoppedTurns(workspaceId, sessionId)).toEqual(["msg_user_stop"]);
    expect(readInterventionTurns(workspaceId, sessionId)).toEqual([]);
  });

  test("人工介入轮次仍只进入人工介入账本", () => {
    markSessionAbortReason(workspaceId, sessionId, "user-stop", {
      generation: "msg_intervention",
      intervention: true,
    });
    expect(readInterventionTurns(workspaceId, sessionId)).toEqual(["msg_intervention"]);
    expect(readUserStoppedTurns(workspaceId, sessionId)).toEqual([]);
  });

  test("旧版字符串数组按人工介入读取，删除时一并清理", () => {
    window.localStorage.setItem(
      `mobilework.intervention-turns.${workspaceId}.${sessionId}`,
      JSON.stringify(["msg_legacy"]),
    );
    expect(readInterventionTurns(workspaceId, sessionId)).toEqual(["msg_legacy"]);
    expect(readUserStoppedTurns(workspaceId, sessionId)).toEqual([]);
    forgetStoppedTurns(workspaceId, sessionId);
    expect(readInterventionTurns(workspaceId, sessionId)).toEqual([]);
  });
});
