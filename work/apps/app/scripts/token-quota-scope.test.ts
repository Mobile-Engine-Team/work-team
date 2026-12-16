import { describe, expect, test, beforeEach } from "bun:test";

import {
  _resetUserModelProviderIdsCacheForTests,
  collectUserModelProviderIds,
  isTokenQuotaManagedProvider,
  isTokenQuotaManagedProviderAsync,
  loadUserModelProviderIds,
} from "../src/react-app/domains/session/status/token-quota-scope";

describe("collectUserModelProviderIds", () => {
  test("keeps only non-builtin model ids", () => {
    const ids = collectUserModelProviderIds([
      { id: "builtin-a", builtin: true },
      { id: "user-a", builtin: false },
      { id: "user-b" },
      { id: "  ", builtin: false },
    ]);
    expect([...ids].sort()).toEqual(["user-a", "user-b"]);
  });
});

describe("isTokenQuotaManagedProvider", () => {
  const userIds = new Set(["my-custom", "local-ollama"]);

  test("user models are not managed", () => {
    expect(isTokenQuotaManagedProvider("my-custom", userIds)).toBe(false);
    expect(isTokenQuotaManagedProvider("local-ollama", userIds)).toBe(false);
  });

  test("builtin / unknown / empty stay managed", () => {
    expect(isTokenQuotaManagedProvider("juzhi-dsv4", userIds)).toBe(true);
    expect(isTokenQuotaManagedProvider("", userIds)).toBe(true);
    expect(isTokenQuotaManagedProvider(null, userIds)).toBe(true);
    expect(isTokenQuotaManagedProvider(undefined, userIds)).toBe(true);
  });
});

describe("loadUserModelProviderIds / async managed", () => {
  beforeEach(() => {
    _resetUserModelProviderIdsCacheForTests();
  });

  test("loads user ids via injected listModels", async () => {
    const ids = await loadUserModelProviderIds({
      listModels: async () => ({
        models: [
          { id: "plat", builtin: true },
          { id: "mine", builtin: false },
        ],
      }),
    });
    expect(ids.has("mine")).toBe(true);
    expect(ids.has("plat")).toBe(false);
  });

  test("async managed skips user provider", async () => {
    const deps = {
      listModels: async () => ({
        models: [{ id: "mine", builtin: false }],
      }),
    };
    expect(await isTokenQuotaManagedProviderAsync("mine", deps)).toBe(false);
    expect(await isTokenQuotaManagedProviderAsync("plat", deps)).toBe(true);
  });

  test("listModels failure does not cache empty set", async () => {
    const empty = await loadUserModelProviderIds({
      listModels: async () => {
        throw new Error("ipc down");
      },
    });
    expect(empty.size).toBe(0);

    const recovered = await loadUserModelProviderIds({
      listModels: async () => ({
        models: [{ id: "mine", builtin: false }],
      }),
    });
    expect(recovered.has("mine")).toBe(true);
  });
});
