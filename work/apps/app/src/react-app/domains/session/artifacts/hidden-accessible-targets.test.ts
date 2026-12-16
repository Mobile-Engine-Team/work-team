import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { OpenTarget } from "./open-target";
import {
  hiddenAccessibleTargetsStorageKey,
  isTrackableAccessibleTarget,
  readHiddenAccessibleTargetIds,
  writeHiddenAccessibleTargetIds,
} from "./hidden-accessible-targets";

function installLocalStorageMock() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "window", {
    value: {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
      },
    },
    configurable: true,
  });
  return store;
}

function makeTarget(overrides: Partial<OpenTarget>): OpenTarget {
  return {
    id: "target-1",
    kind: "file",
    value: "notes.md",
    name: "notes.md",
    preview: "markdown",
    confidence: 0.9,
    reason: "test",
    ...overrides,
  };
}

beforeEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("hiddenAccessibleTargetsStorageKey", () => {
  test("按 workspace+session 组合版本化 key", () => {
    expect(hiddenAccessibleTargetsStorageKey("ws-1", "ses-1")).toBe(
      "openwork.session.hiddenAccessibleTargets.v1:ws-1:ses-1",
    );
  });

  test("缺 workspace 或 session 时没有 key", () => {
    expect(hiddenAccessibleTargetsStorageKey(null, "ses-1")).toBeNull();
    expect(hiddenAccessibleTargetsStorageKey("ws-1", null)).toBeNull();
    expect(hiddenAccessibleTargetsStorageKey("", "ses-1")).toBeNull();
    expect(hiddenAccessibleTargetsStorageKey(undefined, undefined)).toBeNull();
  });
});

describe("readHiddenAccessibleTargetIds", () => {
  test("无 window（非渲染环境）时返回空集合", () => {
    expect(readHiddenAccessibleTargetIds("ws-1", "ses-1").size).toBe(0);
  });

  test("无 key 时不读存储直接返回空集合", () => {
    installLocalStorageMock();
    expect(readHiddenAccessibleTargetIds(null, "ses-1").size).toBe(0);
    expect(readHiddenAccessibleTargetIds("ws-1", null).size).toBe(0);
  });

  test("读取持久化的 id 列表", () => {
    const store = installLocalStorageMock();
    store.set(
      "openwork.session.hiddenAccessibleTargets.v1:ws-1:ses-1",
      JSON.stringify(["a", "b"]),
    );
    expect(readHiddenAccessibleTargetIds("ws-1", "ses-1")).toEqual(new Set(["a", "b"]));
  });

  test("过滤掉非字符串与空白项", () => {
    const store = installLocalStorageMock();
    store.set(
      "openwork.session.hiddenAccessibleTargets.v1:ws-1:ses-1",
      JSON.stringify(["a", 1, "  ", null, "b"]),
    );
    expect(readHiddenAccessibleTargetIds("ws-1", "ses-1")).toEqual(new Set(["a", "b"]));
  });

  test("损坏 JSON / 非数组 payload 返回空集合", () => {
    const store = installLocalStorageMock();
    const key = "openwork.session.hiddenAccessibleTargets.v1:ws-1:ses-1";
    store.set(key, "{not-json");
    expect(readHiddenAccessibleTargetIds("ws-1", "ses-1").size).toBe(0);
    store.set(key, JSON.stringify({ id: "a" }));
    expect(readHiddenAccessibleTargetIds("ws-1", "ses-1").size).toBe(0);
  });
});

describe("writeHiddenAccessibleTargetIds", () => {
  test("写入后可读回同一集合", () => {
    installLocalStorageMock();
    writeHiddenAccessibleTargetIds("ws-1", "ses-1", new Set(["x", "y"]));
    expect(readHiddenAccessibleTargetIds("ws-1", "ses-1")).toEqual(new Set(["x", "y"]));
  });

  test("不同 workspace/session 互不影响", () => {
    installLocalStorageMock();
    writeHiddenAccessibleTargetIds("ws-1", "ses-1", new Set(["x"]));
    expect(readHiddenAccessibleTargetIds("ws-1", "ses-2").size).toBe(0);
    expect(readHiddenAccessibleTargetIds("ws-2", "ses-1").size).toBe(0);
  });

  test("无 key 时不写入", () => {
    const store = installLocalStorageMock();
    writeHiddenAccessibleTargetIds(null, null, new Set(["x"]));
    expect(store.size).toBe(0);
  });

  test("无 window 时静默返回", () => {
    writeHiddenAccessibleTargetIds("ws-1", "ses-1", new Set(["x"]));
    expect(readHiddenAccessibleTargetIds("ws-1", "ses-1").size).toBe(0);
  });
});

describe("isTrackableAccessibleTarget", () => {
  test("可收藏的文件产物可追踪", () => {
    expect(isTrackableAccessibleTarget(makeTarget({ exists: true }))).toBe(true);
  });

  test("localhost 浏览器目标可追踪", () => {
    expect(isTrackableAccessibleTarget(makeTarget({
      kind: "url",
      value: "http://localhost:3000/app",
      preview: "browser",
    }))).toBe(true);
  });

  test("外部 url 与未落盘文件不可追踪", () => {
    expect(isTrackableAccessibleTarget(makeTarget({
      kind: "url",
      value: "https://example.com",
      preview: "browser",
    }))).toBe(false);
    expect(isTrackableAccessibleTarget(makeTarget({ exists: false }))).toBe(false);
    expect(isTrackableAccessibleTarget(makeTarget({}))).toBe(false);
  });
});
