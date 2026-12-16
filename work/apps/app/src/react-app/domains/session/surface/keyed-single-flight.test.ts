import { expect, test } from "bun:test";

import { runKeyedSingleFlight } from "./keyed-single-flight";

test("reuses one request for repeated actions in the same session", async () => {
  const requests = new Map<string, Promise<number>>();
  let calls = 0;
  let release = (value: number) => {};
  const result = new Promise<number>((resolve) => {
    release = resolve;
  });

  const first = runKeyedSingleFlight(requests, "workspace-a\0session-a", async () => {
    calls += 1;
    return result;
  });
  const second = runKeyedSingleFlight(requests, "workspace-a\0session-a", async () => {
    calls += 1;
    return 2;
  });

  expect(second).toBe(first);
  release(1);
  expect(await first).toBe(1);
  expect(calls).toBe(1);
});

test("does not reuse an old session request for a different session", async () => {
  const requests = new Map<string, Promise<string>>();
  const first = runKeyedSingleFlight(requests, "workspace-a\0session-a", async () => "a");
  const second = runKeyedSingleFlight(requests, "workspace-a\0session-b", async () => "b");

  expect(second).not.toBe(first);
  expect(await Promise.all([first, second])).toEqual(["a", "b"]);
});

test("clears a rejected action so the same session can retry", async () => {
  const requests = new Map<string, Promise<number>>();
  const key = "workspace-a\0session-a";

  await expect(runKeyedSingleFlight(requests, key, async () => {
    throw new Error("failed");
  })).rejects.toThrow("failed");

  expect(await runKeyedSingleFlight(requests, key, async () => 2)).toBe(2);
});
