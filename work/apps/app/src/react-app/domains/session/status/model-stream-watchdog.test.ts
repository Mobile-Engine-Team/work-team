import { beforeEach, describe, expect, test } from "bun:test";

import {
  classifyModelStreamTimeout,
  clearModelStreamWatch,
  migrateModelStreamWatchGeneration,
  noteModelStreamActivity,
  noteModelStreamToolState,
  pauseModelStreamWatch,
  readModelStreamWatch,
  startModelStreamWatch,
} from "./model-stream-watchdog";
import { MODEL_CONNECT_TIMEOUT_MS, MODEL_STREAM_IDLE_TIMEOUT_MS } from "@openwork/types/session-failure";

const workspaceId = "ws-watchdog";
const sessionId = "session-watchdog";
const generation = "msg_generation";

function clear() {
  clearModelStreamWatch(workspaceId, sessionId);
}

describe("模型流看门狗（T1/T2）", () => {
  beforeEach(() => {
    clear();
  });

  test("T1：首个输出前超过 180 秒判 network-timeout", () => {
    const startedAt = 1_000;
    startModelStreamWatch(workspaceId, sessionId, generation, startedAt);
    expect(classifyModelStreamTimeout({
      requestStartedAt: startedAt,
      firstOutputAt: null,
      lastActivityAt: startedAt,
      activeToolCount: 0,
      now: startedAt + MODEL_CONNECT_TIMEOUT_MS - 1,
    })).toBeNull();
    expect(classifyModelStreamTimeout({
      requestStartedAt: startedAt,
      firstOutputAt: null,
      lastActivityAt: startedAt,
      activeToolCount: 0,
      now: startedAt + MODEL_CONNECT_TIMEOUT_MS,
    })).toBe("network-timeout");
  });

  test("T2：首个输出后连续 5 分钟无数据判 stream-timeout", () => {
    const startedAt = 1_000;
    startModelStreamWatch(workspaceId, sessionId, generation, startedAt);
    noteModelStreamActivity(workspaceId, sessionId, generation, startedAt + 1_000);
    const watch = readModelStreamWatch(workspaceId, sessionId);
    expect(watch?.firstOutputAt).toBe(startedAt + 1_000);
    expect(classifyModelStreamTimeout({
      requestStartedAt: watch!.requestStartedAt,
      firstOutputAt: watch!.firstOutputAt,
      lastActivityAt: watch!.lastActivityAt,
      activeToolCount: watch!.activeToolCount,
      now: startedAt + 1_000 + MODEL_STREAM_IDLE_TIMEOUT_MS - 1,
    })).toBeNull();
    expect(classifyModelStreamTimeout({
      requestStartedAt: watch!.requestStartedAt,
      firstOutputAt: watch!.firstOutputAt,
      lastActivityAt: watch!.lastActivityAt,
      activeToolCount: watch!.activeToolCount,
      now: startedAt + 1_000 + MODEL_STREAM_IDLE_TIMEOUT_MS,
    })).toBe("stream-timeout");
  });

  test("工具执行期间暂停 T2；工具结束后重新计满窗口", () => {
    const startedAt = 1_000;
    startModelStreamWatch(workspaceId, sessionId, generation, startedAt);
    noteModelStreamActivity(workspaceId, sessionId, generation, startedAt + 1_000);
    noteModelStreamToolState(workspaceId, sessionId, generation, "call-1", "running", startedAt + 1_000);
    const paused = readModelStreamWatch(workspaceId, sessionId)!;
    expect(paused.activeToolCount).toBe(1);
    expect(classifyModelStreamTimeout({
      requestStartedAt: paused.requestStartedAt,
      firstOutputAt: paused.firstOutputAt,
      lastActivityAt: paused.lastActivityAt,
      activeToolCount: paused.activeToolCount,
      now: startedAt + MODEL_STREAM_IDLE_TIMEOUT_MS * 2,
    })).toBeNull();

    noteModelStreamToolState(workspaceId, sessionId, generation, "call-1", "completed", startedAt + MODEL_STREAM_IDLE_TIMEOUT_MS * 2);
    const resumed = readModelStreamWatch(workspaceId, sessionId)!;
    expect(resumed.activeToolCount).toBe(0);
    expect(resumed.lastActivityAt).toBe(startedAt + MODEL_STREAM_IDLE_TIMEOUT_MS * 2);
  });

  test("同一 callID 重复 running 不会重复计数", () => {
    const startedAt = 1_000;
    startModelStreamWatch(workspaceId, sessionId, generation, startedAt);
    noteModelStreamToolState(workspaceId, sessionId, generation, "call-1", "running", startedAt);
    noteModelStreamToolState(workspaceId, sessionId, generation, "call-1", "running", startedAt + 1);
    expect(readModelStreamWatch(workspaceId, sessionId)?.activeToolCount).toBe(1);
    noteModelStreamToolState(workspaceId, sessionId, generation, "call-1", "completed", startedAt + 2);
    expect(readModelStreamWatch(workspaceId, sessionId)?.activeToolCount).toBe(0);
  });

  test("等待权限/压缩时 pause 会把窗口整体后移", () => {
    const startedAt = 1_000;
    startModelStreamWatch(workspaceId, sessionId, generation, startedAt);
    pauseModelStreamWatch(workspaceId, sessionId, startedAt + 170_000);
    const watch = readModelStreamWatch(workspaceId, sessionId)!;
    expect(watch.requestStartedAt).toBe(startedAt + 170_000);
    expect(classifyModelStreamTimeout({
      requestStartedAt: watch.requestStartedAt,
      firstOutputAt: watch.firstOutputAt,
      lastActivityAt: watch.lastActivityAt,
      activeToolCount: watch.activeToolCount,
      now: startedAt + 170_000 + MODEL_CONNECT_TIMEOUT_MS - 1,
    })).toBeNull();
  });

  test("同 generation 重复 start 不重置起点；换代后重建", () => {
    startModelStreamWatch(workspaceId, sessionId, generation, 1_000);
    startModelStreamWatch(workspaceId, sessionId, generation, 50_000);
    expect(readModelStreamWatch(workspaceId, sessionId)?.requestStartedAt).toBe(1_000);

    startModelStreamWatch(workspaceId, sessionId, "next", 100_000);
    const watch = readModelStreamWatch(workspaceId, sessionId);
    expect(watch?.generation).toBe("next");
    expect(watch?.requestStartedAt).toBe(100_000);
  });

  test("generation 迁移保留已有计时", () => {
    startModelStreamWatch(workspaceId, sessionId, generation, 1_000);
    noteModelStreamActivity(workspaceId, sessionId, generation, 2_000);
    migrateModelStreamWatchGeneration(workspaceId, sessionId, "next");
    const watch = readModelStreamWatch(workspaceId, sessionId);
    expect(watch?.generation).toBe("next");
    expect(watch?.firstOutputAt).toBe(2_000);
  });

  test("非当前 generation 的活动不会污染新计时", () => {
    startModelStreamWatch(workspaceId, sessionId, "next", 10_000);
    noteModelStreamActivity(workspaceId, sessionId, generation, 20_000);
    const watch = readModelStreamWatch(workspaceId, sessionId);
    expect(watch?.generation).toBe("next");
    expect(watch?.firstOutputAt).toBeNull();
  });
});
