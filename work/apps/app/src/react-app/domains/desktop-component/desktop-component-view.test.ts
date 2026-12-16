import { describe, expect, test } from "bun:test";

import {
  isBlockingGateState,
  isProvisioningGateState,
  resolveBarPercent,
  resolveComponentGateState,
  resolveDisplayPercent,
  shouldAutoProvision,
} from "./desktop-component-view";
import type { LibreofficeComponentStatus } from "./desktop-component-bridge";

function status(overrides: Partial<LibreofficeComponentStatus> = {}): LibreofficeComponentStatus {
  return {
    installed: false,
    entry: null,
    componentsRoot: "/tmp/components",
    localVersion: null,
    cloudVersion: "25.2.1.2",
    needsUpdate: false,
    addressConfigured: true,
    canProvision: true,
    provisioning: false,
    progress: null,
    lastFailure: null,
    resolveError: null,
    ...overrides,
  };
}

describe("resolveComponentGateState", () => {
  test("桥不可用（web 构建）时整套门控让开", () => {
    expect(resolveComponentGateState({ available: false, status: null, progress: null, failure: null })).toBe("ready");
  });

  test("未拿到状态 → unknown；未安装且可下发 → missing", () => {
    expect(resolveComponentGateState({ available: true, status: null, progress: null, failure: null })).toBe("unknown");
    expect(resolveComponentGateState({ available: true, status: status(), progress: null, failure: null })).toBe("missing");
  });

  test("已安装且版本落后 → outdated；已安装且不落后 → ready", () => {
    expect(
      resolveComponentGateState({ available: true, status: status({ installed: true, needsUpdate: true }), progress: null, failure: null }),
    ).toBe("outdated");
    expect(
      resolveComponentGateState({ available: true, status: status({ installed: true, needsUpdate: false }), progress: null, failure: null }),
    ).toBe("ready");
  });

  test("在途进度按 mode 分成 downloading / updating，且优先于状态快照", () => {
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ installed: true }),
        progress: { phase: "downloading", percent: 30, mode: "install" },
        failure: null,
      }),
    ).toBe("downloading");
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ installed: true, needsUpdate: true }),
        progress: { phase: "extracting", percent: 92, mode: "update" },
        failure: null,
      }),
    ).toBe("updating");
  });

  test("已发起但还没有进度（requesting）算在途，避免点了没反应", () => {
    expect(
      resolveComponentGateState({ available: true, status: status(), progress: null, failure: null, requesting: true }),
    ).toBe("downloading");
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ installed: true, needsUpdate: true }),
        progress: null,
        failure: null,
        requesting: true,
      }),
    ).toBe("updating");
    // 失败记录优先于在途（重试点了但上一轮失败记录还没清）。
    expect(
      resolveComponentGateState({
        available: true,
        status: status(),
        progress: null,
        failure: { reason: "HTTP 503", mode: "install" },
        requesting: true,
      }),
    ).toBe("failed");
  });

  test("失败优先于版本判断（否则重试按钮会丢）", () => {
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ installed: true, needsUpdate: true }),
        progress: null,
        failure: { reason: "HTTP 503", mode: "update" },
      }),
    ).toBe("failed");
  });

  test("主进程记着上次失败也算失败（刷新/切页后仍能重试）", () => {
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ lastFailure: { reason: "sha256", mode: "install", at: 1 } }),
        progress: null,
        failure: null,
      }),
    ).toBe("failed");
  });

  test("组件真的能用时，粘性的失败记录不许再拦人", () => {
    // 快照里还挂着上一轮 404 的失败记录，但这一轮已经装好且不落后 —— 必须放行。
    // 实机现象：进度走到 100% 之后弹「下载失败」，点重试又立刻恢复。
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ installed: true, needsUpdate: false, lastFailure: { reason: "HTTP 404", mode: "install", at: 1 } }),
        progress: null,
        failure: null,
      }),
    ).toBe("ready");
    // 渲染层自己记的失败同理：只要组件可用，就不该停在失败态。
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ installed: true, needsUpdate: false }),
        progress: null,
        failure: { reason: "下载失败", mode: "install" },
      }),
    ).toBe("ready");
    // 反过来：装的是旧版本，失败记录仍然要能拦住（否则更新失败没地方重试）。
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ installed: true, needsUpdate: true, lastFailure: { reason: "HTTP 404", mode: "update", at: 1 } }),
        progress: null,
        failure: null,
      }),
    ).toBe("failed");
  });

  test("没配地址且没装 → unavailable（不是 missing，避免点不动）", () => {
    expect(
      resolveComponentGateState({
        available: true,
        status: status({ canProvision: false, addressConfigured: false }),
        progress: null,
        failure: null,
      }),
    ).toBe("unavailable");
  });
});

describe("状态派生", () => {
  test("阻塞态、在途态、自动下发态分组正确", () => {
    expect(isBlockingGateState("missing")).toBe(true);
    expect(isBlockingGateState("failed")).toBe(true);
    expect(isBlockingGateState("ready")).toBe(false);
    expect(isBlockingGateState("unavailable")).toBe(false);
    expect(isProvisioningGateState("downloading")).toBe(true);
    expect(isProvisioningGateState("updating")).toBe(true);
    expect(isProvisioningGateState("failed")).toBe(false);
    expect(shouldAutoProvision("missing")).toBe(true);
    expect(shouldAutoProvision("outdated")).toBe(true);
    expect(shouldAutoProvision("failed")).toBe(false);
  });

  test("百分比钳制在 0-100，未知时回落失败前的长度", () => {
    expect(resolveDisplayPercent({ phase: "downloading", percent: 42, mode: "install" })).toBe(42);
    expect(resolveDisplayPercent({ phase: "downloading", percent: 180, mode: "install" })).toBe(100);
    expect(resolveDisplayPercent({ phase: "downloading", percent: null, mode: "install" }, 60)).toBe(60);
    expect(resolveDisplayPercent(null, null)).toBeNull();
    expect(resolveDisplayPercent({ phase: "failed", percent: null, mode: "install" }, 60)).toBe(60);
  });

  test("进度条长度：在途只认本轮进度，失败才用上一轮长度兜底", () => {
    // 上一轮装完留下 100，这一轮刚发起还没有进度事件 → 必须走不定态，不能先画满。
    expect(resolveBarPercent("downloading", null, 100)).toBeNull();
    expect(resolveBarPercent("updating", null, 100)).toBeNull();
    // 有进度事件就照它画。
    expect(resolveBarPercent("downloading", 0, 100)).toBe(0);
    expect(resolveBarPercent("downloading", 30, 100)).toBe(30);
    // 失败：本轮进度优先，其次上一轮长度，都没有才满格红条。
    expect(resolveBarPercent("failed", 45, 100)).toBe(45);
    expect(resolveBarPercent("failed", null, 60)).toBe(60);
    expect(resolveBarPercent("failed", null, null)).toBe(100);
  });
});
