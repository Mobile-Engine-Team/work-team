import { describe, expect, it } from "bun:test";

import {
  FIRST_SEND_PREPARE_RETRY_DELAYS_MS,
  FirstSendModelUnreachableError,
  firstSendModelFailureMessage,
  isRetryableFirstSendModelFailure,
  isRetryableFirstSendPreparationError,
  runFirstSendPrepareWithRetry,
} from "./first-send-prepare-retry";

const unreachable = (status: Parameters<typeof firstSendModelFailureMessage>[0]["status"]) =>
  new FirstSendModelUnreachableError(status, firstSendModelFailureMessage({ status }));

describe("firstSendModelFailureMessage（首发错误文案单一来源）", () => {
  it("auth-required / empty 各自的业务文案", () => {
    expect(firstSendModelFailureMessage({ status: "auth-required" })).toBe(
      "Model provider authentication is required",
    );
    expect(firstSendModelFailureMessage({ status: "empty" })).toBe(
      "No model provider is configured for this workspace",
    );
  });

  it("unreachable 是兜底档（含 loading / retrying 这类非终态，见模块注释的范围说明）", () => {
    for (const status of ["unreachable", "loading", "retrying"] as const) {
      expect(firstSendModelFailureMessage({ status })).toBe(
        "Workspace model runtime is unreachable",
      );
    }
  });
});

describe("可重试判据", () => {
  it("只把 unreachable 判为可重试：auth-required / empty 是业务事实，重试只会白等", () => {
    expect(isRetryableFirstSendModelFailure({ status: "unreachable" })).toBe(true);
    expect(isRetryableFirstSendModelFailure({ status: "auth-required" })).toBe(false);
    expect(isRetryableFirstSendModelFailure({ status: "empty" })).toBe(false);
    expect(isRetryableFirstSendModelFailure({ status: "ready" })).toBe(false);
  });

  it("端点解析失败（connection lost）与模型 unreachable 同类", () => {
    expect(isRetryableFirstSendPreparationError(new Error("connection lost"))).toBe(true);
    expect(isRetryableFirstSendPreparationError(unreachable("unreachable"))).toBe(true);
    // 确定性失败不重试：专家选择冲突、模型不在工作区、余额拦截。
    expect(isRetryableFirstSendPreparationError(new Error("专家选择已变更，请重新发送。"))).toBe(false);
    expect(
      isRetryableFirstSendPreparationError(
        new Error("The selected draft model is not available in this workspace"),
      ),
    ).toBe(false);
    expect(isRetryableFirstSendPreparationError(new Error("token-quota-blocked"))).toBe(false);
  });

  it("auth-required 的 FirstSendModelUnreachableError 不重试（status 参与判定）", () => {
    expect(isRetryableFirstSendPreparationError(unreachable("auth-required"))).toBe(false);
    expect(isRetryableFirstSendPreparationError(unreachable("empty"))).toBe(false);
  });
});

describe("runFirstSendPrepareWithRetry（静默重试）", () => {
  it("默认节奏 0.5s / 1s / 2s，成功即返回且不再多跑", async () => {
    expect([...FIRST_SEND_PREPARE_RETRY_DELAYS_MS]).toEqual([500, 1_000, 2_000]);
    const waits: number[] = [];
    let calls = 0;
    const result = await runFirstSendPrepareWithRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw unreachable("unreachable");
        return "ok";
      },
      { wait: async (delayMs) => void waits.push(delayMs) },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(waits).toEqual([500, 1_000]);
  });

  it("次数用尽后抛出最后一次错误（浮层据此呈现），总共 1+3 次尝试", async () => {
    let calls = 0;
    const waits: number[] = [];
    await expect(
      runFirstSendPrepareWithRetry(
        async () => {
          calls += 1;
          throw unreachable("unreachable");
        },
        { wait: async (delayMs) => void waits.push(delayMs) },
      ),
    ).rejects.toThrow("Workspace model runtime is unreachable");
    expect(calls).toBe(4);
    expect(waits).toEqual([500, 1_000, 2_000]);
  });

  it("每次重试前先做恢复动作；恢复动作自身失败不阻断重试", async () => {
    const events: string[] = [];
    let calls = 0;
    const result = await runFirstSendPrepareWithRetry(
      async () => {
        calls += 1;
        events.push(`prepare:${calls}`);
        if (calls === 1) throw unreachable("unreachable");
        return "ok";
      },
      {
        refresh: async () => {
          events.push("refresh");
          throw new Error("refreshRouteState failed");
        },
        wait: async () => void events.push("wait"),
      },
    );
    expect(result).toBe("ok");
    expect(events).toEqual(["prepare:1", "refresh", "wait", "prepare:2"]);
  });

  it("connection lost 也走重试（端点解析失败与 ready 读回失败是同一类瞬态）", async () => {
    let calls = 0;
    const result = await runFirstSendPrepareWithRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("connection lost");
        return "ok";
      },
      { wait: async () => undefined },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(2);
  });

  it("onRetry 每次决定重试时回调一次，attempt 与节奏一一对应（用于诊断计数）", async () => {
    const seen: Array<{ attempt: number; delayMs: number }> = [];
    await expect(
      runFirstSendPrepareWithRetry(
        async () => {
          throw unreachable("unreachable");
        },
        {
          wait: async () => undefined,
          onRetry: (attempt, delayMs) => void seen.push({ attempt, delayMs }),
        },
      ),
    ).rejects.toThrow();
    expect(seen).toEqual([
      { attempt: 0, delayMs: 500 },
      { attempt: 1, delayMs: 1_000 },
      { attempt: 2, delayMs: 2_000 },
    ]);
  });

  it("不重试的失败不触发 onRetry（诊断里 retries=0 即「静默重试没参与」）", async () => {
    const seen: number[] = [];
    await expect(
      runFirstSendPrepareWithRetry(
        async () => {
          throw unreachable("auth-required");
        },
        { wait: async () => undefined, onRetry: (attempt) => void seen.push(attempt) },
      ),
    ).rejects.toThrow();
    expect(seen).toEqual([]);
  });

  it("确定性失败立即抛出：不刷新、不等待、不重跑", async () => {
    let calls = 0;
    const events: string[] = [];
    await expect(
      runFirstSendPrepareWithRetry(
        async () => {
          calls += 1;
          throw new Error("The selected draft model is not available in this workspace");
        },
        {
          refresh: async () => void events.push("refresh"),
          wait: async () => void events.push("wait"),
        },
      ),
    ).rejects.toThrow("not available in this workspace");
    expect(calls).toBe(1);
    expect(events).toEqual([]);
  });

  it("auth-required 立即抛出：用户该去认证，不该被静默重试拖 3.5s", async () => {
    let calls = 0;
    await expect(
      runFirstSendPrepareWithRetry(
        async () => {
          calls += 1;
          throw unreachable("auth-required");
        },
        { wait: async () => undefined },
      ),
    ).rejects.toThrow("Model provider authentication is required");
    expect(calls).toBe(1);
  });
});
