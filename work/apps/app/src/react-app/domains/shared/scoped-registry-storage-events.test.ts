import { afterEach, describe, expect, test } from "bun:test";

import {
  notifyScopedRegistryWritten,
  resetScopedRegistryWrittenListenersForTests,
  subscribeScopedRegistryWritten,
} from "./scoped-registry-storage-events";

afterEach(() => {
  resetScopedRegistryWrittenListenersForTests();
});

describe("scoped registry storage events", () => {
  test("notifies listeners for the written account and registry path", () => {
    const changes: Array<{ accountId: string; path: string }> = [];
    subscribeScopedRegistryWritten((change) => {
      changes.push(change);
    });

    notifyScopedRegistryWritten({ accountId: "account", path: "skills/registry.json" });

    expect(changes).toEqual([{ accountId: "account", path: "skills/registry.json" }]);
  });
});
