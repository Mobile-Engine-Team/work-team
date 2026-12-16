import { describe, expect, test } from "bun:test";

import type { RuntimeRequestOutcome } from "@/app/lib/runtime-availability";

import { nextAvailabilityStatus } from "./workspace-availability-machine";
import { WorkspaceAvailabilityStore } from "./workspace-availability-store";

function outcome(endpointKey: string, phase: RuntimeRequestOutcome["phase"], at = 1) {
  return { endpointKey, phase, at };
}

describe("nextAvailabilityStatus（纯迁移表）", () => {
  test("success / business-failure → reachable（业务失败不降级，应答即存活证据）", () => {
    expect(nextAvailabilityStatus("unknown", "success")).toBe("reachable");
    expect(nextAvailabilityStatus("degraded", "success")).toBe("reachable");
    expect(nextAvailabilityStatus("degraded", "business-failure")).toBe("reachable");
    expect(nextAvailabilityStatus("unknown", "business-failure")).toBe("reachable");
  });

  test("transient-failure → degraded", () => {
    expect(nextAvailabilityStatus("unknown", "transient-failure")).toBe("degraded");
    expect(nextAvailabilityStatus("reachable", "transient-failure")).toBe("degraded");
    expect(nextAvailabilityStatus("degraded", "transient-failure")).toBe("degraded");
  });

  test("aborted-no-evidence 不迁移", () => {
    expect(nextAvailabilityStatus("reachable", "aborted-no-evidence")).toBe("reachable");
    expect(nextAvailabilityStatus("degraded", "aborted-no-evidence")).toBe("degraded");
    expect(nextAvailabilityStatus("unknown", "aborted-no-evidence")).toBe("unknown");
  });
});

type FakeClock = {
  store: WorkspaceAvailabilityStore;
  waits: Array<{ ms: number; resolve: () => void; reject: (error: unknown) => void }>;
};

function createStore(at = 1): FakeClock {
  const waits: FakeClock["waits"] = [];
  const store = new WorkspaceAvailabilityStore({
    now: () => at,
    log: () => undefined,
    sleepFn: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        const entry = { ms, resolve, reject };
        waits.push(entry);
        signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      }),
  });
  return { store, waits };
}

function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

describe("WorkspaceAvailabilityStore 状态迁移与事件", () => {
  test("状态不变时 listener 不触发；恢复跳变携带 previous=degraded", () => {
    const { store } = createStore();
    const transitions: unknown[] = [];
    store.subscribe("k", (transition) => transitions.push(transition));

    store.record(outcome("k", "transient-failure"));
    store.record(outcome("k", "transient-failure"));
    expect(transitions).toHaveLength(1);
    expect(store.getSnapshot("k").status).toBe("degraded");

    store.record(outcome("k", "success"));
    expect(transitions).toHaveLength(2);
    const recovery = transitions[1] as { previous: string; next: string };
    expect(recovery.previous).toBe("degraded");
    expect(recovery.next).toBe("reachable");
  });

  test("业务失败证据 → reachable（探活必然终结 degraded）", () => {
    const { store } = createStore();
    store.record(outcome("k", "transient-failure"));
    store.record(outcome("k", "business-failure"));
    expect(store.getSnapshot("k").status).toBe("reachable");
  });

  test("调用方 abort（no-evidence）不污染状态", () => {
    const { store } = createStore();
    store.record(outcome("k", "success"));
    store.record(outcome("k", "aborted-no-evidence"));
    expect(store.getSnapshot("k").status).toBe("reachable");
  });

  test("恢复计数递增；acquire 重置（抖动上限的计数基准）", () => {
    const { store } = createStore();
    store.acquire("k");
    for (let i = 0; i < 3; i += 1) {
      store.record(outcome("k", "transient-failure"));
      store.record(outcome("k", "success"));
    }
    expect(store.getSnapshot("k").recoveries).toBe(3);
    store.acquire("k");
    expect(store.getSnapshot("k").recoveries).toBe(0);
    store.release("k");
    store.release("k");
  });
});

describe("WorkspaceAvailabilityStore 探活", () => {
  test("degraded + acquire → 按退避节奏探活；探活成功驱动恢复并停探", async () => {
    const { store, waits } = createStore();
    const probes: number[] = [];
    let tick = 0;
    const probe = () => {
      probes.push(tick);
      tick += 1;
      // 探活成功经传输层记录链路上报
      store.record(outcome("k", "success"));
      return Promise.resolve();
    };
    store.acquire("k", probe);
    store.record(outcome("k", "transient-failure"));

    await flushMicrotasks();
    // 第一轮：等 2s（退避首个 delay）后才探
    expect(probes).toHaveLength(0);
    expect(waits[0]?.ms).toBe(2_000);
    waits[0].resolve();
    await flushMicrotasks();
    expect(probes).toHaveLength(1);
    expect(store.getSnapshot("k").status).toBe("reachable");
    store.release("k");
  });

  test("探活失败保持 degraded，转 10s 心跳", async () => {
    const { store, waits } = createStore();
    const probe = () => {
      store.record(outcome("k", "transient-failure"));
      return Promise.resolve();
    };
    store.acquire("k", probe);
    store.record(outcome("k", "transient-failure"));

    await flushMicrotasks();
    waits[0].resolve(); // 2s
    await flushMicrotasks();
    waits[1].resolve(); // 4s
    await flushMicrotasks();
    waits[2].resolve(); // 8s
    await flushMicrotasks();
    waits[3].resolve(); // 10s（封顶心跳）
    await flushMicrotasks();
    waits[4].resolve(); // 10s
    expect(store.getSnapshot("k").status).toBe("degraded");
    expect(waits.map((wait) => wait.ms)).toEqual([2_000, 4_000, 8_000, 10_000, 10_000]);
    store.release("k");
  });

  test("无 acquire 不探活（防多工作区探活风暴）", async () => {
    const { store, waits } = createStore();
    store.record(outcome("k", "transient-failure"));
    await flushMicrotasks();
    expect(waits).toHaveLength(0);
  });

  test("release 中止在途探活等待", async () => {
    const { store, waits } = createStore();
    const probe = () => Promise.resolve();
    store.acquire("k", probe);
    store.record(outcome("k", "transient-failure"));
    await flushMicrotasks();
    expect(waits).toHaveLength(1);
    store.release("k");
    await expect(waits[0].reject).toBeDefined();
    // abort 触发 sleep reject，循环退出；无新等待产生
    await flushMicrotasks();
    const count = waits.length;
    await flushMicrotasks();
    expect(waits.length).toBe(count);
  });

  test("探活恢复达上限后不再自起探活（交还手动/真实流量）", async () => {
    const { store, waits } = createStore();
    const probe = () => {
      store.record(outcome("k", "success"));
      return Promise.resolve();
    };
    store.acquire("k", probe);
    for (let cycle = 0; cycle < 6; cycle += 1) {
      store.record(outcome("k", "transient-failure"));
      // eslint-disable-next-line no-await-in-loop
      await flushMicrotasks();
      const waitCountBefore = waits.length;
      waits[waitCountBefore - 1]?.resolve();
      // eslint-disable-next-line no-await-in-loop
      await flushMicrotasks();
    }
    // 5 次恢复后，第 6 次 degrade 不再排新的探活等待
    const waitsBefore = waits.length;
    store.record(outcome("k", "transient-failure"));
    await flushMicrotasks();
    expect(waits.length).toBe(waitsBefore);
    store.release("k");
  });
});
