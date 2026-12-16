import assert from "node:assert/strict";
import test from "node:test";

import { exponentialDelays, runWithBudget, sleep } from "./backoff.mjs";

test("shared backoff exposes capped delays", () => {
  assert.deepEqual(
    exponentialDelays({ baseMs: 25, maxMs: 80, attempts: 5 }),
    [25, 50, 80, 80, 80],
  );
});

test("shared sleep handles zero, completion, and abort", async () => {
  await sleep(0);
  await sleep(1);

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await assert.rejects(sleep(10, alreadyAborted.signal), { name: "AbortError" });

  const midWait = new AbortController();
  const pending = sleep(10_000, midWait.signal);
  midWait.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("shared retry budget waits in order and stops on a defined result", async () => {
  const waits = [];
  const attempts = [];
  const result = await runWithBudget({
    label: "shared-backoff-test",
    delays: [5, 10, 20],
    sleepFn: async (ms) => {
      waits.push(ms);
    },
    attempt: async (attempt) => {
      attempts.push(attempt);
      return attempt === 1 ? "done" : undefined;
    },
  });
  assert.equal(result, "done");
  assert.deepEqual(waits, [5, 10]);
  assert.deepEqual(attempts, [0, 1]);

  const exhausted = await runWithBudget({
    label: "shared-backoff-exhausted",
    delays: [0],
    attempt: async () => undefined,
  });
  assert.equal(exhausted, undefined);
});
