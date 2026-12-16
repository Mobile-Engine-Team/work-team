import { describe, expect, test } from "bun:test";

import {
  createAccountLogoutRunner,
  runAccountLogoutFromUi,
  type AccountLogoutActions,
} from "../src/react-app/domains/settings/mobilework/lib/account-logout";

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe("account logout flow", () => {
  test("UI boundary consumes a rejection and reports it exactly once", async () => {
    const feedback: string[] = [];

    await expect(
      runAccountLogoutFromUi(
        () => Promise.reject(new Error("logout failed")),
        () => feedback.push("failed"),
      ),
    ).resolves.toBeUndefined();

    expect(feedback).toEqual(["failed"]);
  });

  test("aborts the current session before logout and closes settings after success", async () => {
    const events: string[] = [];
    const runner = createAccountLogoutRunner();

    await runner.run({
      abortCurrentSession: async () => {
        events.push("abort");
      },
      logout: async () => {
        events.push("logout");
      },
      onLoggedOut: () => events.push("loggedOut"),
      onBusyChange: (busy) => events.push(busy ? "busy" : "idle"),
    });

    expect(events).toEqual(["busy", "abort", "logout", "loggedOut", "idle"]);
  });

  test("does not logout or close settings when abort fails", async () => {
    const events: string[] = [];
    const failure = new Error("abort failed");
    const runner = createAccountLogoutRunner();
    const actions: AccountLogoutActions = {
      abortCurrentSession: () => Promise.reject(failure),
      logout: async () => {
        events.push("logout");
      },
      onLoggedOut: () => events.push("loggedOut"),
      onBusyChange: (busy) => events.push(busy ? "busy" : "idle"),
    };

    await expect(runner.run(actions)).rejects.toBe(failure);
    expect(events).toEqual(["busy", "idle"]);
  });

  test("does not close settings when logout fails", async () => {
    const events: string[] = [];
    const failure = new Error("logout failed");
    const runner = createAccountLogoutRunner();
    const actions: AccountLogoutActions = {
      logout: () => Promise.reject(failure),
      onLoggedOut: () => events.push("loggedOut"),
      onBusyChange: (busy) => events.push(busy ? "busy" : "idle"),
    };

    await expect(runner.run(actions)).rejects.toBe(failure);
    expect(events).toEqual(["busy", "idle"]);
  });

  test("coalesces repeated confirmation while logout is in flight", async () => {
    const pendingLogout = deferred();
    const events: string[] = [];
    const runner = createAccountLogoutRunner();
    const actions: AccountLogoutActions = {
      logout: () => {
        events.push("logout");
        return pendingLogout.promise;
      },
      onLoggedOut: () => events.push("loggedOut"),
      onBusyChange: (busy) => events.push(busy ? "busy" : "idle"),
    };

    const first = runner.run(actions);
    const repeated = runner.run(actions);

    expect(repeated).toBe(first);
    expect(events).toEqual(["busy", "logout"]);

    pendingLogout.resolve();
    await first;
    expect(events).toEqual(["busy", "logout", "loggedOut", "idle"]);
  });
});
