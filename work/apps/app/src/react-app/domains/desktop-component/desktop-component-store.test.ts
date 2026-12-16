import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { LibreofficeComponentStatus, LibreofficeProvisionProgress } from "./desktop-component-bridge";
import { resolveDisplayPercent } from "./desktop-component-view";
import {
  applyDesktopComponentProgress,
  ensureDesktopComponentReady,
  refreshDesktopComponentStatus,
  resetDesktopComponentStore,
  retryDesktopComponentProvision,
  selectComponentGate,
  startDesktopComponentProvision,
  startDesktopComponentSync,
  useDesktopComponentStore,
} from "./desktop-component-store";

type WindowStub = { __MOBILEWORK__?: { components?: Record<string, unknown> } };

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

function installBridgeStub(bridge: Record<string, unknown> | null): void {
  const target = globalThis as unknown as { window?: WindowStub };
  if (bridge === null) {
    target.window = {};
    return;
  }
  target.window = { __MOBILEWORK__: { components: bridge } };
}

function gate() {
  return selectComponentGate(useDesktopComponentStore.getState());
}

beforeEach(() => {
  resetDesktopComponentStore();
});

afterEach(() => {
  resetDesktopComponentStore();
  delete (globalThis as unknown as { window?: WindowStub }).window;
});

describe("组件状态镜像", () => {
  test("refresh 拉到缺失态 → missing", async () => {
    installBridgeStub({ getLibreofficeStatus: async () => status() });
    const fetched = await refreshDesktopComponentStatus();
    expect(fetched?.installed).toBe(false);
    expect(gate()).toBe("missing");
    expect(useDesktopComponentStore.getState().synced).toBe(true);
  });

  test("web 构建没有桥 → 门控让开，refresh 返回 null", async () => {
    installBridgeStub(null);
    expect(await refreshDesktopComponentStatus()).toBeNull();
    expect(gate()).toBe("ready");
  });

  test("失败终态记成 failure，点重新下载成功后回到 ready", async () => {
    let attempt = 0;
    installBridgeStub({
      getLibreofficeStatus: async () => status({ installed: attempt > 1 }),
      provisionLibreoffice: async () => {
        attempt += 1;
        if (attempt === 1) return { status: "failed", mode: "install", reason: "HTTP 503" };
        return { status: "installed", mode: "install" };
      },
    });

    await refreshDesktopComponentStatus();
    const failed = await startDesktopComponentProvision();
    expect(failed?.status).toBe("failed");
    expect(useDesktopComponentStore.getState().failure?.reason).toBe("HTTP 503");
    expect(gate()).toBe("failed");

    const ok = await retryDesktopComponentProvision();
    expect(ok?.status).toBe("installed");
    expect(gate()).toBe("ready");
  });

  test("进度事件驱动门控：downloading/updating，done 后刷新成 ready", async () => {
    let installed = false;
    installBridgeStub({
      getLibreofficeStatus: async () => status({ installed }),
      provisionLibreoffice: async () => {
        installed = true;
        return { status: "installed", mode: "update" };
      },
    });
    await refreshDesktopComponentStatus();

    applyDesktopComponentProgress({ phase: "downloading", percent: 30, mode: "install" } as LibreofficeProvisionProgress);
    expect(gate()).toBe("downloading");
    expect(useDesktopComponentStore.getState().lastPercent).toBe(30);

    applyDesktopComponentProgress({ phase: "extracting", percent: 92, mode: "update" } as LibreofficeProvisionProgress);
    expect(gate()).toBe("updating");

    installed = true;
    applyDesktopComponentProgress({ phase: "done", percent: 100, mode: "update" } as LibreofficeProvisionProgress);
    // done 会异步刷新状态，等一拍再断言。
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(gate()).toBe("ready");
  });

  test("新一轮下发不继承上轮的 100%：点下载到第一帧之间进度是未知而不是满格", async () => {
    let resolveProvision: ((value: { status: string; mode: string }) => void) | null = null;
    // 经闭包取值：直接写 resolveProvision?.() 会被控制流分析收窄成 null（赋值发生在 Promise 回调里）。
    const settleProvision = (value: { status: string; mode: string }) => resolveProvision?.(value);
    installBridgeStub({
      getLibreofficeStatus: async () => status(),
      provisionLibreoffice: () => new Promise((resolve) => { resolveProvision = resolve; }),
    });
    await refreshDesktopComponentStatus();

    // 上一轮装完的正常收尾：lastPercent 会被落成 100（失败红条长度兜底用）。
    applyDesktopComponentProgress({ phase: "done", percent: 100, mode: "install" } as LibreofficeProvisionProgress);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(useDesktopComponentStore.getState().lastPercent).toBe(100);

    // 新一轮开始：在途但还没有任何进度事件，此时不能拿上一轮的 100 当兜底。
    void startDesktopComponentProvision();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const stateNow = useDesktopComponentStore.getState();
    expect(gate()).toBe("downloading");
    expect(stateNow.lastPercent).toBeNull();
    // 界面画进度条用的就是这个值：未知时报 null（走不定态），而不是 100。
    expect(resolveDisplayPercent(stateNow.progress, stateNow.lastPercent)).toBeNull();

    settleProvision({ status: "failed", mode: "install" });
  });

  test("ensure 只在 missing/outdated 时触发一次下发", async () => {
    let provisionCalls = 0;
    installBridgeStub({
      getLibreofficeStatus: async () => status(),
      provisionLibreoffice: async () => {
        provisionCalls += 1;
        return { status: "skipped", mode: "install", reason: "未配置" };
      },
    });
    await refreshDesktopComponentStatus();
    ensureDesktopComponentReady();
    ensureDesktopComponentReady();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(provisionCalls).toBe(1);
  });

  test("失败事件先落记录：门控不会退回 missing，也不会自动再下一轮", async () => {
    let provisionCalls = 0;
    installBridgeStub({
      getLibreofficeStatus: async () => status(),
      provisionLibreoffice: async () => {
        provisionCalls += 1;
        return { status: "skipped", mode: "install" };
      },
    });
    await refreshDesktopComponentStatus();
    expect(gate()).toBe("missing");

    applyDesktopComponentProgress({ phase: "failed", percent: null, mode: "install" } as LibreofficeProvisionProgress);
    expect(gate()).toBe("failed");
    expect(useDesktopComponentStore.getState().failure).not.toBeNull();

    ensureDesktopComponentReady();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(provisionCalls).toBe(0);
  });

  test("装好那一刻不因快照里还挂着旧失败而弹失败卡", async () => {
    // 上一轮 404 留下的失败记录仍在主进程快照里（lastFailure 是粘性字段）。
    installBridgeStub({
      getLibreofficeStatus: async () => status({
        installed: false,
        lastFailure: { reason: "HTTP 404", mode: "install", at: 1 },
      }),
    });
    await refreshDesktopComponentStatus();
    expect(gate()).toBe("failed");

    // 这一轮下载成功：done 事件先到，状态刷新还没回来。
    applyDesktopComponentProgress({ phase: "done", percent: 100, mode: "install" } as LibreofficeProvisionProgress);
    expect(gate()).toBe("ready");
    expect(useDesktopComponentStore.getState().failure).toBeNull();
  });

  test("刷新到「已安装且不落后」时清掉残留失败记录", async () => {
    let snapshot = status({ installed: false, lastFailure: { reason: "HTTP 404", mode: "install", at: 1 } });
    installBridgeStub({ getLibreofficeStatus: async () => snapshot });
    await refreshDesktopComponentStatus();
    expect(gate()).toBe("failed");

    // 组件装好后再刷新：失败记录应作废，门控回到就绪。
    snapshot = status({ installed: true, needsUpdate: false, lastFailure: { reason: "HTTP 404", mode: "install", at: 1 } });
    await refreshDesktopComponentStatus();
    expect(gate()).toBe("ready");
    expect(useDesktopComponentStore.getState().failure).toBeNull();
    expect(useDesktopComponentStore.getState().lastPercent).toBeNull();
  });

  test("startDesktopComponentSync 订阅进度，取消订阅后不再更新", async () => {
    let push: ((progress: LibreofficeProvisionProgress) => void) | null = null;
    // 闭包取值：直接 push?.() 会被控制流分析收窄成 null（赋值发生在回调里）。
    const emitProgress = (progress: LibreofficeProvisionProgress) => push?.(progress);
    installBridgeStub({
      getLibreofficeStatus: async () => status(),
      provisionLibreoffice: async () => ({ status: "skipped", mode: "install" }),
      onProvisionProgress: (callback: (progress: LibreofficeProvisionProgress) => void) => {
        push = callback;
        return () => { push = null; };
      },
    });

    const unsubscribe = startDesktopComponentSync();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(push).not.toBeNull();
    emitProgress({ phase: "downloading", percent: 45, mode: "install" });
    expect(useDesktopComponentStore.getState().progress?.percent).toBe(45);

    unsubscribe();
    expect(push).toBeNull();
  });
});
