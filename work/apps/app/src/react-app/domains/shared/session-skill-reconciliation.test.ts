import { describe, expect, test } from "bun:test";

import {
  createSelfReloadSuppression,
  isSelfReloadEventSuppressed,
  suppressSelfReloadEvents,
} from "./session-skill-reconciliation";

describe("self reload suppression —— 按服务端事件 seq ack(非时间窗)", () => {
  test("seq <= ack 上限的事件被抑制,与到达时间无关", () => {
    const suppression = createSelfReloadSuppression();
    suppressSelfReloadEvents(suppression, "workspace-A", 42);

    expect(isSelfReloadEventSuppressed(suppression, "workspace-A", 41)).toBe(true);
    expect(isSelfReloadEventSuppressed(suppression, "workspace-A", 42)).toBe(true);
    // reload 之后的真实变更(seq 更大)不抑制——晚到多久都不影响判定
    expect(isSelfReloadEventSuppressed(suppression, "workspace-A", 43)).toBe(false);
  });

  test("ack 按工作区隔离", () => {
    const suppression = createSelfReloadSuppression();
    suppressSelfReloadEvents(suppression, "workspace-A", 42);

    expect(isSelfReloadEventSuppressed(suppression, "workspace-B", 42)).toBe(false);
  });

  test("eventCursor 缺失(老服务端)不登记;无 seq 的事件不抑制", () => {
    const suppression = createSelfReloadSuppression();
    suppressSelfReloadEvents(suppression, "workspace-A", undefined);

    expect(isSelfReloadEventSuppressed(suppression, "workspace-A", 1)).toBe(false);
    expect(isSelfReloadEventSuppressed(suppression, "workspace-A", undefined)).toBe(false);
  });

  test("ack 上限只增不减(多次自 reload 不回退)", () => {
    const suppression = createSelfReloadSuppression();
    suppressSelfReloadEvents(suppression, "workspace-A", 42);
    suppressSelfReloadEvents(suppression, "workspace-A", 40);

    expect(isSelfReloadEventSuppressed(suppression, "workspace-A", 42)).toBe(true);
  });
});
