import { describe, expect, test } from "bun:test";

import { createRegistryStore, registryKeyOf } from "./registry-store";
import { resetScopedRegistryMutationQueuesForTests } from "./scoped-registry-mutation";

type RegistryValue = Record<string, unknown>;

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function memoryStorage(initial: Record<string, RegistryValue> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    storage: {
      read: async (accountId: string, path: string, fallback: RegistryValue) =>
        structuredClone(values.get(JSON.stringify([accountId, path])) ?? fallback),
      write: async (accountId: string, path: string, value: RegistryValue) => {
        values.set(JSON.stringify([accountId, path]), structuredClone(value));
      },
    },
  };
}

describe("registry store", () => {
  test("serializes same-account mutations against the latest persisted value", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const { values, storage } = memoryStorage();
    const firstWrite = deferred<void>();
    let writes = 0;
    const store = createRegistryStore({
      ...storage,
      write: async (accountId, path, value) => {
        writes += 1;
        if (writes === 1) await firstWrite.promise;
        await storage.write(accountId, path, value);
      },
    });

    const first = store.getState().setKey("account", "skills/registry.json", {}, "alpha", 1);
    const second = store.getState().setKey("account", "skills/registry.json", {}, "beta", 2);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(writes).toBe(1);
    firstWrite.resolve();
    await Promise.all([first, second]);
    expect(values.get(JSON.stringify(["account", "skills/registry.json"]))).toEqual({ alpha: 1, beta: 2 });
  });

  test("keeps the same registry path isolated between accounts", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const { values, storage } = memoryStorage();
    const store = createRegistryStore(storage);

    await Promise.all([
      store.getState().setKey("account-a", "skills/registry.json", {}, "shared", { enabled: false }),
      store.getState().setKey("account-b", "skills/registry.json", {}, "shared", { enabled: true }),
    ]);

    expect(values.get(JSON.stringify(["account-a", "skills/registry.json"]))).toEqual({ shared: { enabled: false } });
    expect(values.get(JSON.stringify(["account-b", "skills/registry.json"]))).toEqual({ shared: { enabled: true } });
    expect(store.getState().entries[registryKeyOf("account-a", "skills/registry.json")]?.data).toEqual({ shared: { enabled: false } });
    expect(store.getState().entries[registryKeyOf("account-b", "skills/registry.json")]?.data).toEqual({ shared: { enabled: true } });
  });

  test("reloads an account registry after an out-of-band write", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const key = JSON.stringify(["account", "skills/registry.json"]);
    const { values, storage } = memoryStorage({ [key]: { shared: { enabled: true } } });
    const store = createRegistryStore(storage);

    await store.getState().reload("account", "skills/registry.json", {});
    values.set(key, { shared: { enabled: false } });
    await store.getState().reload("account", "skills/registry.json", {});

    expect(store.getState().entries[registryKeyOf("account", "skills/registry.json")]?.data).toEqual({
      shared: { enabled: false },
    });
  });
    test("#352 refreshes a cached installed-skill registry when its consumer remounts", async () => {
      resetScopedRegistryMutationQueuesForTests();
      const key = JSON.stringify(["account", "skills/registry.json"]);
      const { values, storage } = memoryStorage({
        [key]: { "mobilework-skill-creator": { installed: true } },
      });
    const store = createRegistryStore(storage);

    store.getState().ensureLoaded("account", "skills/registry.json", {});
    await flush();
    values.set(key, {
        "mobilework-skill-creator": { installed: true },
        "mw-regression-proof": { installed: true },
    });

    await store.getState().reload("account", "skills/registry.json", {});

    expect(store.getState().entries[registryKeyOf("account", "skills/registry.json")]?.data).toEqual({
        "mobilework-skill-creator": { installed: true },
        "mw-regression-proof": { installed: true },
    });
  });

  test("coalesces concurrent remount refreshes into one trailing read", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const refreshed = deferred<RegistryValue>();
    let readCalls = 0;
    const store = createRegistryStore({
      read: async () => {
        readCalls += 1;
        if (readCalls === 1) return { "skill-creator": { installed: true } };
        return refreshed.promise;
      },
      write: async () => undefined,
    });

    store.getState().ensureLoaded("account", "skills/registry.json", {});
    await flush();
    const first = store.getState().reload("account", "skills/registry.json", {});
    const second = store.getState().reload("account", "skills/registry.json", {});
    const third = store.getState().reload("account", "skills/registry.json", {});

    expect(readCalls).toBe(2);
    refreshed.resolve({
      "skill-creator": { installed: true },
      "mw-regression-proof": { installed: true },
    });
    await Promise.all([first, second, third]);

    expect(readCalls).toBe(3);
    expect(store.getState().entries[registryKeyOf("account", "skills/registry.json")]?.data).toEqual({
      "skill-creator": { installed: true },
      "mw-regression-proof": { installed: true },
    });
  });

  test("queues one follow-up refresh when reload races an initial read", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const path = "skills/registry.json";
    const oldValue = { "skill-creator": { installed: true } };
    let persisted: RegistryValue = structuredClone(oldValue);
    const initialRead = deferred<RegistryValue>();
    let readCalls = 0;
    const store = createRegistryStore({
      read: async () => {
        readCalls += 1;
        if (readCalls === 1) return initialRead.promise;
        return structuredClone(persisted);
      },
      write: async () => undefined,
    });

    store.getState().ensureLoaded("account", path, {});
    persisted = {
      ...persisted,
      "out-of-band-skill": { installed: true },
    };
    const first = store.getState().reload("account", path, {});
    const second = store.getState().reload("account", path, {});

    expect(readCalls).toBe(1);
    initialRead.resolve(oldValue);
    await Promise.all([first, second]);

    expect(readCalls).toBe(2);
    expect(store.getState().entries[registryKeyOf("account", path)]?.data).toEqual({
      "skill-creator": { installed: true },
      "out-of-band-skill": { installed: true },
    });
  });

  test("queues a follow-up when a remount reload races an active remount reload", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const path = "skills/registry.json";
    const oldValue = { "skill-creator": { installed: true } };
    let persisted: RegistryValue = structuredClone(oldValue);
    const firstRemountRead = deferred<RegistryValue>();
    let readCalls = 0;
    const store = createRegistryStore({
      read: async () => {
        readCalls += 1;
        if (readCalls === 1) return firstRemountRead.promise;
        return structuredClone(persisted);
      },
      write: async () => undefined,
    });

    const firstRemount = store.getState().reload("account", path, {});
    persisted = {
      ...persisted,
      "out-of-band-skill": { installed: true },
    };
    const secondRemount = store.getState().reload("account", path, {});

    expect(readCalls).toBe(1);
    firstRemountRead.resolve(oldValue);
    await Promise.all([firstRemount, secondRemount]);

    expect(readCalls).toBe(2);
    expect(store.getState().entries[registryKeyOf("account", path)]?.data).toEqual({
      "skill-creator": { installed: true },
      "out-of-band-skill": { installed: true },
    });
  });

  test("queues one follow-up when a write event invalidates an active remount refresh", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const path = "skills/registry.json";
    const oldValue = { "skill-creator": { installed: true } };
    let persisted: RegistryValue = structuredClone(oldValue);
    const remountRead = deferred<RegistryValue>();
    let readCalls = 0;
    const store = createRegistryStore({
      read: async () => {
        readCalls += 1;
        if (readCalls === 2) return remountRead.promise;
        return structuredClone(persisted);
      },
      write: async () => undefined,
    });

    store.getState().ensureLoaded("account", path, {});
    await flush();
    const remount = store.getState().reload("account", path, {});
    persisted = {
      ...persisted,
      "out-of-band-skill": { installed: true },
    };
    const written = store.getState().reload("account", path, {});
    const duplicateEvent = store.getState().reload("account", path, {});

    expect(readCalls).toBe(2);
    remountRead.resolve(oldValue);
    await Promise.all([remount, written, duplicateEvent]);

    expect(readCalls).toBe(3);
    expect(store.getState().entries[registryKeyOf("account", path)]?.data).toEqual({
      "skill-creator": { installed: true },
      "out-of-band-skill": { installed: true },
    });
  });

  test("keeps a local write when an older remount refresh resolves later", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const path = "skills/registry.json";
    const oldValue = { "skill-creator": { installed: true } };
    let persisted: RegistryValue = structuredClone(oldValue);
    const refreshed = deferred<RegistryValue>();
    let readCalls = 0;
    const store = createRegistryStore({
      read: async () => {
        readCalls += 1;
        if (readCalls === 2) return refreshed.promise;
        return structuredClone(persisted);
      },
      write: async (_accountId, _path, value) => {
        persisted = structuredClone(value);
      },
    });

    store.getState().ensureLoaded("account", path, {});
    await flush();
    const refreshing = store.getState().reload("account", path, {});
    await store.getState().setKey("account", path, {}, "local-skill", { installed: true });
    refreshed.resolve(oldValue);
    await refreshing;

    expect(store.getState().entries[registryKeyOf("account", path)]?.data).toEqual({
      "skill-creator": { installed: true },
      "local-skill": { installed: true },
    });
  });

  test("refreshes only the requested account and path", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const path = "skills/registry.json";
    const keyA = JSON.stringify(["account-a", path]);
    const keyB = JSON.stringify(["account-b", path]);
    const { values, storage } = memoryStorage({
      [keyA]: { "skill-a": { installed: true } },
      [keyB]: { "skill-b": { installed: true } },
    });
    const store = createRegistryStore(storage);

    store.getState().ensureLoaded("account-a", path, {});
    store.getState().ensureLoaded("account-b", path, {});
    await flush();
    const entryBBefore = store.getState().entries[registryKeyOf("account-b", path)];
    values.set(keyA, {
      "skill-a": { installed: true },
      "skill-a-2": { installed: true },
    });

    await store.getState().reload("account-a", path, {});

    expect(store.getState().entries[registryKeyOf("account-a", path)]?.data).toEqual({
      "skill-a": { installed: true },
      "skill-a-2": { installed: true },
    });
    expect(store.getState().entries[registryKeyOf("account-b", path)]).toBe(entryBBefore);
    expect(entryBBefore?.data).toEqual({ "skill-b": { installed: true } });
  });

  test("keeps the previous snapshot visible when a remount refresh fails", async () => {
    resetScopedRegistryMutationQueuesForTests();
    const path = "skills/registry.json";
    const oldValue = { "skill-creator": { installed: true } };
    let readCalls = 0;
    const store = createRegistryStore({
      read: async () => {
        readCalls += 1;
        if (readCalls === 1) return oldValue;
        throw new Error("refresh failed");
      },
      write: async () => undefined,
    });

    store.getState().ensureLoaded("account", path, {});
    await flush();
    const refreshing = store.getState().reload("account", path, {});
    const duringRefresh = store.getState().entries[registryKeyOf("account", path)];

    expect(duringRefresh).toEqual({ data: oldValue, loading: true, loaded: true });
    await refreshing;
    expect(store.getState().entries[registryKeyOf("account", path)]).toEqual({
      data: oldValue,
      loading: false,
      loaded: true,
    });
  });
});
