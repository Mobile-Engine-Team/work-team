import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import {
  dismissInterruptedSessionRecovery,
  getSessionRecovery,
  parsePersistedSessionRecoveryRecord,
  registerSessionRecoveryRun,
  type SessionRecoveryPauseReason,
  useSessionRecoveryStore,
} from "./session-recovery-store";

// scheduleActiveTransition（reconnected→active 延迟 2s 转移）的生命周期治理测试。
// 模块级 reconnectedTimers Map 在测试间靠 store.reset()（集中清理点）复位。
const WS = "ws_recovery_store";
const SES = "ses_recovery_store";
// messageId 按字典序递增 = 更新的 run（registerRun 的单调性守卫依赖这一点）。
const MSG = "msg_018bcfe568001234567890abcd";
const MSG_NEWER = "msg_018bcfe568001234567890abce";

function store() {
  return useSessionRecoveryStore.getState();
}

function registerAndReconnect(messageId = MSG) {
  store().registerRun(WS, SES, messageId);
  store().markReconnected(WS, SES, messageId);
}

beforeEach(() => {
  store().reset();
  jest.useFakeTimers();
});

describe("新消息接替中断任务", () => {
  test("发送即关闭旧中断提示，重新读取与迟到事件均不能复活旧卡", () => {
    store().registerRun(WS, SES, MSG);
    store().markPaused(WS, SES, MSG, "interrupted");
    dismissInterruptedSessionRecovery(WS, SES);
    const dismissed = getSessionRecovery(WS, SES);
    expect(dismissed?.phase).toBe("stopped");
    expect(parsePersistedSessionRecoveryRecord(dismissed, Date.now())?.phase).toBe("stopped");
    store().markPaused(WS, SES, MSG, "interrupted");
    expect(getSessionRecovery(WS, SES)?.phase).toBe("stopped");

    const next = registerSessionRecoveryRun(WS, SES, MSG_NEWER);
    next.accepted();
    store().markPaused(WS, SES, MSG, "interrupted");
    expect(getSessionRecovery(WS, SES)).toMatchObject({ messageId: MSG_NEWER, phase: "active" });
  });

  test("新消息提交失败不会遗留活跃恢复记录或重开旧中断卡", () => {
    store().registerRun(WS, SES, MSG);
    store().markPaused(WS, SES, MSG, "interrupted");
    dismissInterruptedSessionRecovery(WS, SES);
    const next = registerSessionRecoveryRun(WS, SES, MSG_NEWER);
    next.failed();
    expect(getSessionRecovery(WS, SES)).toBeNull();
  });

  test("只关闭目标任务的中断提示，不干预正常运行和等待确认", () => {
    const reasons: SessionRecoveryPauseReason[] = ["permission", "question", "tool", "active-run"];
    for (const reason of reasons) {
      store().reset();
      store().registerRun(WS, SES, MSG);
      dismissInterruptedSessionRecovery(WS, SES);
      expect(getSessionRecovery(WS, SES)?.phase).toBe("active");
      store().markPaused(WS, SES, MSG, reason);
      dismissInterruptedSessionRecovery(WS, SES);
      expect(getSessionRecovery(WS, SES)?.pauseReason).toBe(reason);
    }
    store().markPaused(WS, SES, MSG, "interrupted");
    dismissInterruptedSessionRecovery(WS, "another-session");
    expect(getSessionRecovery(WS, SES)?.pauseReason).toBe("interrupted");
  });
});

afterEach(() => {
  store().reset();
  jest.useRealTimers();
});

describe("scheduleActiveTransition", () => {
  test("markReconnected 立即落 reconnected，2s 后自动转 active", () => {
    registerAndReconnect();
    expect(getSessionRecovery(WS, SES)?.phase).toBe("reconnected");
    expect(jest.getTimerCount()).toBe(1);

    jest.advanceTimersByTime(1_999);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("reconnected");

    jest.advanceTimersByTime(1);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");
    expect(jest.getTimerCount()).toBe(0);
  });

  test("2s 窗口内记录被更新（转 interrupted / waiting）→ 旧定时器触发为 no-op，不覆盖新状态", () => {
    // 状态校验收敛在 markActive 自身（要求 messageId 一致且 phase 仍为 reconnected）。
    registerAndReconnect();
    store().markPaused(WS, SES, MSG, "interrupted");
    jest.advanceTimersByTime(2_000);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("paused");
    expect(getSessionRecovery(WS, SES)?.pauseReason).toBe("interrupted");

    registerAndReconnect();
    store().schedule(WS, SES, MSG, {
      failedAttempts: 1,
      nextRetryAt: Date.now() + 60_000,
      errorCategory: "network",
    });
    jest.advanceTimersByTime(2_000);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("waiting");
  });

  test("2s 窗口内新 run（更新 messageId）→ 旧定时器触发为 no-op，不回退新记录", () => {
    registerAndReconnect(MSG);
    store().registerRun(WS, SES, MSG_NEWER);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");

    jest.advanceTimersByTime(2_000);
    const record = getSessionRecovery(WS, SES);
    expect(record?.messageId).toBe(MSG_NEWER);
    expect(record?.phase).toBe("active");
  });

  test("同 key 重复 markReconnected：旧定时器被替换，2s 窗口只算最新一次", () => {
    registerAndReconnect();
    jest.advanceTimersByTime(1_000);
    registerAndReconnect();
    expect(jest.getTimerCount()).toBe(1);

    // 距第二次 markReconnected 仅 1s（距第一次已 2s）：若旧定时器没被替换，
    // 此刻已被错误转成 active。
    jest.advanceTimersByTime(1_000);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("reconnected");

    jest.advanceTimersByTime(1_000);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");
  });

  test("clear 退役记录时取消挂起的转移（reset 之外的退役路径）", () => {
    registerAndReconnect();
    expect(jest.getTimerCount()).toBe(1);

    store().clear(WS, SES, MSG);
    expect(getSessionRecovery(WS, SES)).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("clear 的 messageId 不匹配时不删记录、也不取消转移", () => {
    registerAndReconnect();
    store().clear(WS, SES, MSG_NEWER);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("reconnected");
    expect(jest.getTimerCount()).toBe(1);

    jest.advanceTimersByTime(2_000);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");
  });

  test("reset 清空全部挂起转移（集中清理点回归钉点）", () => {
    registerAndReconnect();
    store().registerRun(WS, "ses_recovery_store_2", MSG);
    store().markReconnected(WS, "ses_recovery_store_2", MSG);
    expect(jest.getTimerCount()).toBe(2);

    store().reset();
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(2_000);
    expect(getSessionRecovery(WS, SES)).toBeNull();
  });
});
