import { describe, expect, test } from "bun:test";

import {
  createRegistryRevisionGuard,
  mutateScopedRegistry,
  resetScopedRegistryMutationQueuesForTests,
} from "./scoped-registry-mutation";

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

describe("mutateScopedRegistry", () => {
  test("serializes injected read-modify-write mutations for the same account and path", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const values = new Map<string, Record<string, number>>([
      ["account:skills/registry.json", {}],
    ]);
    const firstWrite = deferred<void>();
    let writes = 0;
    const storage = {
      read: async (accountId: string, path: string) =>
        structuredClone(values.get(`${accountId}:${path}`) ?? {}),
      write: async (accountId: string, path: string, value: Record<string, number>) => {
        writes += 1;
        if (writes === 1) await firstWrite.promise;
        values.set(`${accountId}:${path}`, structuredClone(value));
      },
    };

    const alpha = mutateScopedRegistry({
      accountId: "account",
      path: "skills/registry.json",
      initial: {},
      storage,
      mutate: (current) => ({ ...current, alpha: 1 }),
    });
    const beta = mutateScopedRegistry({
      accountId: "account",
      path: "skills/registry.json",
      initial: {},
      storage,
      mutate: (current) => ({ ...current, beta: 2 }),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(writes).toBe(1);
    firstWrite.resolve();
    await Promise.all([alpha, beta]);

    expect(values.get("account:skills/registry.json")).toEqual({ alpha: 1, beta: 2 });
  });
});

describe("createRegistryRevisionGuard", () => {
  test("rejects an initial read after a local update advances the revision", () => {
    const guard = createRegistryRevisionGuard();
    const initialReadRevision = guard.current();

    guard.advance();

    expect(guard.isCurrent(initialReadRevision)).toBe(false);
  });

  test("rejects an old scope read after account or path reset", () => {
    const guard = createRegistryRevisionGuard();
    const oldScopeRevision = guard.current();

    const newScopeRevision = guard.advance();

    expect(guard.isCurrent(oldScopeRevision)).toBe(false);
    expect(guard.isCurrent(newScopeRevision)).toBe(true);
  });
});
