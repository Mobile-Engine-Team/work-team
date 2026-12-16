import { expect, spyOn, test } from "bun:test";

import { runWithBudget } from "./backoff";

test("waits the declared delays before each attempt and stops at the first defined result", async () => {
  const waits: number[] = [];
  const attempts: number[] = [];
  const result = await runWithBudget({
    label: "seq",
    delays: [10, 20, 30],
    sleepFn: async (ms) => {
      waits.push(ms);
    },
    attempt: async (attempt) => {
      attempts.push(attempt);
      return attempt === 1 ? "ok" : undefined;
    },
  });

  expect(result).toBe("ok");
  expect(waits).toEqual([10, 20]);
  expect(attempts).toEqual([0, 1]);
});

test("returns undefined after exhausting the budget", async () => {
  let attempts = 0;
  const result = await runWithBudget({
    label: "exhaust",
    delays: [0, 0],
    sleepFn: async () => {},
    attempt: async () => {
      attempts += 1;
      return undefined;
    },
  });

  expect(result).toBeUndefined();
  expect(attempts).toBe(2);
});

test("logs one labeled line per attempt", async () => {
  const debug = spyOn(console, "debug").mockImplementation(() => {});
  let calls: unknown[][];
  try {
    await runWithBudget({
      label: "my-label",
      delays: [0, 0],
      sleepFn: async () => {},
      attempt: async () => undefined,
    });
  } finally {
    calls = debug.mock.calls.map((call: unknown[]) => [...call]);
    debug.mockRestore();
  }

  expect(calls).toEqual([
    ["[retry] my-label attempt 1/2"],
    ["[retry] my-label attempt 2/2"],
  ]);
});

test("rejects with AbortError before the first attempt when the signal is already aborted", async () => {
  let attempts = 0;
  const controller = new AbortController();
  controller.abort();

  const pending = runWithBudget({
    label: "pre-aborted",
    delays: [0],
    signal: controller.signal,
    attempt: async () => {
      attempts += 1;
      return undefined;
    },
  });

  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(attempts).toBe(0);
});

test("rejects with AbortError when the signal aborts mid-wait", async () => {
  const controller = new AbortController();
  const pending = runWithBudget({
    label: "mid-wait",
    delays: [60_000],
    signal: controller.signal,
    attempt: async () => undefined,
  });
  controller.abort();

  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
