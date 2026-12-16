import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { installBridgeMock, type MockHandle } from "../src/test/helpers/mock-window";

/**
 * Unit test for the cross-instance registry store (the fix for "自定义工具新增后
 * 需要重新打开才在输入框显示"). We stub the IPC persistence layer and assert the
 * store-level invariants that make two components on the same (accountId, path)
 * observe each other's writes without a remount.
 */

// Controllable stubs for the persistence layer the store imports.
let readCalls = 0;
let readImpl: (accountId: string, path: string, fallback: unknown) => Promise<unknown> = async (
  _a,
  _p,
  fallback,
) => fallback;
const writes: Array<{ accountId: string; path: string; value: unknown }> = [];

let bridgeMock: MockHandle;

const { useRegistryStore, registryKeyOf } = await import(
  "../src/react-app/domains/shared/registry-store"
);

const flush = () => new Promise((r) => setTimeout(r, 0));
const deferred = <T>() => {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
};

beforeEach(() => {
  readCalls = 0;
  writes.length = 0;
  readImpl = async (_a, _p, fallback) => fallback;
  // 桥按测试安装/还原(mobilework-client 的 bridge() 逐调用读 window.__MOBILEWORK__),
  // 代替 mock.module —— 进程级遮蔽会泄漏到随后加载的测试文件。
  bridgeMock = installBridgeMock(async (action, payload) => {
    if (action === "presets:list") return { skills: [] };
    if (action === "store:read") {
      readCalls += 1;
      const request = payload as { accountId: string; path: string; fallback: unknown };
      return { value: await readImpl(request.accountId, request.path, request.fallback) };
    }
    if (action === "store:write") {
      const request = payload as { accountId: string; path: string; value: unknown };
      writes.push({ accountId: request.accountId, path: request.path, value: request.value });
      return { ok: true };
    }
    if (action === "metrics:record") return undefined;
    throw new Error(`unexpected bridge action: ${action}`);
  });
  // Reset the singleton between tests so cached entries don't leak across cases.
  useRegistryStore.setState({ entries: {} });
});

afterEach(() => {
  bridgeMock.restore();
});

describe("registry-store", () => {
  it("loads once and shares the value across the same (accountId, path)", async () => {
    readImpl = async () => ({ tycMcp: { connected: true } });
    const store = useRegistryStore.getState();

    // Two 'consumers' on the same key both call ensureLoaded (as two mounted hooks would).
    store.ensureLoaded("acct1", "connectors/registry/ws1.json", {});
    store.ensureLoaded("acct1", "connectors/registry/ws1.json", {});
    await flush();

    // Exactly one disk read despite two consumers (concurrent-mount dedupe).
    expect(readCalls).toBe(1);
    const entry = useRegistryStore.getState().entries[registryKeyOf("acct1", "connectors/registry/ws1.json")];
    expect(entry?.loaded).toBe(true);
    expect(entry?.loading).toBe(false);
    expect(entry?.data).toEqual({ tycMcp: { connected: true } });
  });

  it("setKey merges into the shared entry and persists — a second reader sees it immediately", async () => {
    const path = "connectors/registry/ws1.json";
    useRegistryStore.getState().ensureLoaded("acct1", path, {});
    await flush();

    // Simulate the config page adding a custom connector.
    await useRegistryStore.getState().setKey("acct1", path, {}, "custom-tool", { custom: { id: "custom-tool" } });

    // The composer, reading the same key, sees it without any remount / re-read.
    const entry = useRegistryStore.getState().entries[registryKeyOf("acct1", path)];
    expect(entry?.data).toEqual({ "custom-tool": { custom: { id: "custom-tool" } } });
    // Persisted through the IPC layer.
    expect(writes).toEqual([
      { accountId: "acct1", path, value: { "custom-tool": { custom: { id: "custom-tool" } } } },
    ]);
    // Serialized mutations re-read the latest persisted value before merging.
    expect(readCalls).toBe(2);
  });

  it("update merges a partial object", async () => {
    const path = "skills/registry.json";
    readImpl = async () => ({ a: { enabled: true } });
    useRegistryStore.getState().ensureLoaded("acct1", path, {});
    await flush();

    await useRegistryStore.getState().update("acct1", path, {}, { b: { enabled: false } });
    const entry = useRegistryStore.getState().entries[registryKeyOf("acct1", path)];
    expect(entry?.data).toEqual({ a: { enabled: true }, b: { enabled: false } });
  });

  it("writing one registry keeps another registry's entry reference stable (selector granularity)", async () => {
    const pathA = "connectors/registry/ws1.json";
    const pathB = "skills/registry.json";
    const store = useRegistryStore.getState();
    store.ensureLoaded("acct1", pathA, {});
    store.ensureLoaded("acct1", pathB, {});
    await flush();

    const keyB = registryKeyOf("acct1", pathB);
    const entryBBefore = useRegistryStore.getState().entries[keyB];

    // Write to A only.
    await useRegistryStore.getState().setKey("acct1", pathA, {}, "x", 1);

    const entryBAfter = useRegistryStore.getState().entries[keyB];
    // B's entry object identity is untouched → a selector on B won't re-render.
    expect(entryBAfter).toBe(entryBBefore);
  });

  it("isolates registries by account", async () => {
    const path = "connectors/registry/ws1.json";
    const store = useRegistryStore.getState();
    store.ensureLoaded("acct1", path, {});
    store.ensureLoaded("acct2", path, {});
    await flush();

    await useRegistryStore.getState().setKey("acct1", path, {}, "only-a", { v: 1 });

    const a = useRegistryStore.getState().entries[registryKeyOf("acct1", path)];
    const b = useRegistryStore.getState().entries[registryKeyOf("acct2", path)];
    expect(a?.data).toEqual({ "only-a": { v: 1 } });
    expect(b?.data).toEqual({});
  });

  it("does not re-read a key that is already loaded on a later ensureLoaded", async () => {
    const path = "connectors/registry/ws1.json";
    const persisted = { before: true };
    readImpl = async () => persisted;
    await useRegistryStore.getState().ensureLoaded("acct1", path, {});
    expect(readCalls).toBe(1);
    expect(useRegistryStore.getState().entries[registryKeyOf("acct1", path)]?.data).toEqual({
      before: true,
    });

    // ensureLoaded is the once-only cache primitive; remount refreshes use reload.
    useRegistryStore.getState().ensureLoaded("acct1", path, {});
    await flush();
    expect(readCalls).toBe(1);
  });

  it("coalesces concurrent remount refreshes into one trailing read", async () => {
    const path = "skills/registry.json";
    readImpl = async () => ({ "mobilework-skill-creator": { installed: true } });
    useRegistryStore.getState().ensureLoaded("acct1", path, {});
    await flush();

    const refreshed = deferred<unknown>();
    readImpl = async () => refreshed.promise;
    const first = useRegistryStore.getState().reload("acct1", path, {});
    const second = useRegistryStore.getState().reload("acct1", path, {});
    const third = useRegistryStore.getState().reload("acct1", path, {});

    expect(readCalls).toBe(2);
    refreshed.resolve({
      "mobilework-skill-creator": { installed: true },
      "mw-regression-proof": { installed: true },
    });
    await Promise.all([first, second, third]);

    expect(readCalls).toBe(3);
    expect(useRegistryStore.getState().entries[registryKeyOf("acct1", path)]?.data).toEqual({
      "mobilework-skill-creator": { installed: true },
      "mw-regression-proof": { installed: true },
    });
  });
});
