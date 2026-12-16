import { describe, expect, test } from "bun:test";

import { runKeyedAutomationTick } from "../src/react-app/domains/automation/automation-tick-guard";

describe("automation tick single-flight", () => {
  test("coalesces overlapping ticks for the same account", async () => {
    const requests = new Map<string, Promise<string>>();
    let executions = 0;
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = runKeyedAutomationTick(requests, "account-a", async () => {
      executions += 1;
      await blocked;
      return "done";
    });
    const second = runKeyedAutomationTick(requests, "account-a", async () => {
      executions += 1;
      return "unexpected";
    });

    expect(second).toBe(first);
    expect(executions).toBe(0);
    release?.();
    await expect(first).resolves.toBe("done");
    expect(executions).toBe(1);
    expect(requests.size).toBe(0);
  });

  test("does not block different accounts", async () => {
    const requests = new Map<string, Promise<string>>();
    const executions: string[] = [];

    const first = runKeyedAutomationTick(requests, "account-a", async () => {
      executions.push("a");
      return "a";
    });
    const second = runKeyedAutomationTick(requests, "account-b", async () => {
      executions.push("b");
      return "b";
    });

    await expect(Promise.all([first, second])).resolves.toEqual(["a", "b"]);
    expect(executions).toEqual(["a", "b"]);
  });
});
