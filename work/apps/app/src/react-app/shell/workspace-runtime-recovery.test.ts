import { describe, expect, it } from "bun:test";

import type { RuntimeAvailabilityStatus } from "@/react-app/kernel/workspace-availability";

import { shouldRecoverWorkspaceRuntime } from "./workspace-runtime-recovery";

const transition = (previous: RuntimeAvailabilityStatus, next: RuntimeAvailabilityStatus) => ({
  previous,
  next,
});

describe("shouldRecoverWorkspaceRuntime（恢复动作门闩）", () => {
  it("degraded→reachable 是设计文档定义的恢复事件", () => {
    expect(shouldRecoverWorkspaceRuntime(transition("degraded", "reachable"))).toBe(true);
  });

  it("unknown→reachable 同样必须重武装（引擎端点键带端口，换代后订阅落到新键）", () => {
    // 回归：此前门闩写死 `previous === "degraded"`，换代后新键从 unknown 起步，
    // 第一次成功请求不触发恢复，readiness 的 unreachable 终态就永久挂着。
    expect(shouldRecoverWorkspaceRuntime(transition("unknown", "reachable"))).toBe(true);
  });

  it("未进入 reachable 的跳变不触发（探活失败、状态未变）", () => {
    expect(shouldRecoverWorkspaceRuntime(transition("unknown", "degraded"))).toBe(false);
    expect(shouldRecoverWorkspaceRuntime(transition("degraded", "degraded"))).toBe(false);
    expect(shouldRecoverWorkspaceRuntime(transition("reachable", "degraded"))).toBe(false);
    expect(shouldRecoverWorkspaceRuntime(transition("reachable", "unknown"))).toBe(false);
  });

  it("reachable→reachable 不重复恢复", () => {
    expect(shouldRecoverWorkspaceRuntime(transition("reachable", "reachable"))).toBe(false);
  });
});
