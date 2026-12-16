import { describe, expect, spyOn, test } from "bun:test";
import {
  FIRST_SEND_BACKSTOP_DELAYS_MS,
  createFirstSendSnapshotBackstop,
} from "./first-send-backstop";
import type { SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

/** 立即 resolve 的 sleep 接缝：记录等待序列，驱动时刻表尽快跑完。 */
const immediateSleep = (calls: number[]) => async (ms: number) => {
  calls.push(ms);
};

/** 手动放行的 sleep 接缝：每一次等待都挂起，直到 release()；signal abort 时 reject。 */
const manualSleep = () => {
  const calls: number[] = [];
  let releaseCurrent: (() => void) | null = null;
  const sleepFn = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      calls.push(ms);
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      releaseCurrent = () => resolve();
    });
  return {
    calls,
    sleepFn,
    release: () => releaseCurrent?.(),
  };
};

describe("createFirstSendSnapshotBackstop", () => {
  test("默认时刻表保持 1200/3500/8000/15000（首次触发仍在 1200ms）", () => {
    expect(FIRST_SEND_BACKSTOP_DELAYS_MS).toEqual([1200, 3500, 8000, 15000]);
  });

  test("按时刻表逐个等待并触发 pull，顺序与次数一致", async () => {
    const sleeps: number[] = [];
    const pulls: number[] = [];
    createFirstSendSnapshotBackstop({
      delays: [5, 10, 15],
      sleepFn: immediateSleep(sleeps),
      readActivity: () => "thinking",
      pull: () => {
        pulls.push(Date.now());
      },
    });
    await flush();
    expect(sleeps).toEqual([5, 10, 15]);
    expect(pulls).toHaveLength(3);
  });

  test("responding 时跳过本次 pull，但时刻表继续走完（R9）", async () => {
    const activities: SessionActivityStatus[] = ["thinking", "responding", "thinking"];
    let tick = 0;
    const pulls: number[] = [];
    createFirstSendSnapshotBackstop({
      delays: [1, 1, 1],
      sleepFn: immediateSleep([]),
      readActivity: () => activities[tick++] ?? "thinking",
      pull: () => {
        pulls.push(tick);
      },
    });
    await flush();
    // 第 2 拍 responding 跳过，其余两拍补拉；readActivity 每拍都被调用（时刻表未中断）。
    expect(pulls).toEqual([1, 3]);
    expect(tick).toBe(3);
  });

  test("cancel 后不再等待也不再触发（路由切换/卸载路径）", async () => {
    const manual = manualSleep();
    const pulls: number[] = [];
    const backstop = createFirstSendSnapshotBackstop({
      delays: [1, 1, 1],
      sleepFn: manual.sleepFn,
      readActivity: () => "thinking",
      pull: () => {
        pulls.push(1);
      },
    });
    // 第一拍等待中取消：等待被 abort，后续时刻不再排。
    backstop.cancel();
    await flush();
    expect(manual.calls).toHaveLength(1);
    expect(pulls).toHaveLength(0);
  });

  test("两拍之间 cancel：已触发的保留，未触发的不补", async () => {
    const manual = manualSleep();
    const pulls: number[] = [];
    const backstop = createFirstSendSnapshotBackstop({
      delays: [1, 1, 1],
      sleepFn: manual.sleepFn,
      readActivity: () => "thinking",
      pull: () => {
        pulls.push(1);
      },
    });
    manual.release(); // 放行第一拍
    await flush();
    expect(pulls).toHaveLength(1);
    backstop.cancel(); // 第二拍等待中取消
    await flush();
    expect(manual.calls).toHaveLength(2);
    expect(pulls).toHaveLength(1);
  });

  test("单次 pull 抛错只作废本次，不取消后续时刻（与原独立 timer 一致）", async () => {
    const pulls: number[] = [];
    createFirstSendSnapshotBackstop({
      delays: [1, 1],
      sleepFn: immediateSleep([]),
      readActivity: () => "thinking",
      pull: () => {
        pulls.push(1);
        if (pulls.length === 1) throw new Error("snapshot failed");
      },
    });
    await flush();
    expect(pulls).toHaveLength(2);
  });

  test("每拍打 `[retry] {label} attempt i/n` 日志", async () => {
    const debug = spyOn(console, "debug").mockImplementation(() => undefined);
    try {
      createFirstSendSnapshotBackstop({
        delays: [1, 1],
        sleepFn: immediateSleep([]),
        label: "first-send-backstop-test",
        readActivity: () => "responding", // 全跳过，只验证日志与等待
        pull: () => undefined,
      });
      await flush();
      expect(debug).toHaveBeenCalledWith("[retry] first-send-backstop-test attempt 1/2");
      expect(debug).toHaveBeenCalledWith("[retry] first-send-backstop-test attempt 2/2");
    } finally {
      debug.mockRestore();
    }
  });
});

// 「发送失败不排补拉」由调用侧担保：session-send-controller.submitFirstSend 里调度语句位于
// try/catch/finally 之后的成功路径（throw / 被拦 return 都到不了），不属于本模块契约。
