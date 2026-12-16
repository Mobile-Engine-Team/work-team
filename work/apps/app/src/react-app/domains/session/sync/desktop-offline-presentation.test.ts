// 桌面（Windows）离线确认与恢复呈现的隔离（2026-09-15 重连误报修复，端到端引擎路径）：
// 内网环境公网探活误报（msftconnecttest 不可达但任务经内网网关正常）触发 browser-offline /
// 探活连败 → handleOffline 确认离线。修复前 markDesktopOfflineWaiting 会把健康运行（active）
// 翻成 waiting —— 弹「连接已断开——正在尝试重新连接 · 10 秒后尝试第 1/5 次」假卡，且探活
// 每 3s 刷新倒计时、offlineConfirmed 压住结算，卡片反复出现、久挂不消。
// 修复后：健康运行不被翻转；真实 waiting 记录只刷新倒计时；exhausted 不被复活成等待。

import { beforeEach, describe, expect, test } from "bun:test";

import { installLocalStorageMock } from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { getSessionRecovery, useSessionRecoveryStore } from "../status/session-recovery-store";
import {
  trackWorkspaceSessionSync,
  __disposeWorkspaceSessionSyncForTest,
  __startWorkspaceSessionSyncForTest,
} from "./session-sync";
import type { SessionSyncEngineDeps } from "./sync-engine";
import type { SyncOptions } from "./sync-types";

installLocalStorageMock();

const workspaceId = "workspace-offline-presentation";
const sessionId = "session-offline-presentation";
// registerRun 校验 OpenCode messageId 形制（msg_ + 12 位 hex + 14 位字母数字）。
const messageId = "msg_0123456789ababcdefghijklmn";

const input: SyncOptions = {
  workspaceId,
  baseUrl: "http://127.0.0.1:40953",
};

type ConnectivityHandler = () => void;

function makeDeps(listeners: Map<string, ConnectivityHandler>): Partial<SessionSyncEngineDeps> {
  // 定时器全部捕获不触发：测试同步驱动（browser-offline 监听器直调），
  // 重试/看门狗/探活定时器不得在用例里异步点火。
  let timerHandle = 0;
  return {
    isWindowsDesktop: () => true,
    probeDesktopInternetReachability: () => Promise.resolve(false),
    addConnectivityListener: (_target, type, handler) => {
      listeners.set(type, handler);
    },
    removeConnectivityListener: (_target, type) => {
      listeners.delete(type);
    },
    visibilityState: () => "visible",
    isBrowserOnline: () => true,
    setTimeout: (() => ++timerHandle) as unknown as SessionSyncEngineDeps["setTimeout"],
    clearTimeout: () => {},
    setInterval: (() => ++timerHandle) as unknown as SessionSyncEngineDeps["setInterval"],
    clearInterval: () => {},
    // 握手成功后挂一条永不结束的流：引擎停在 connected（onOpen 已触发、无 onClose）。
    subscribe: () => Promise.resolve({
      stream: (async function* generate() {
        await new Promise<void>(() => {});
      })(),
    }),
  };
}

async function startConnectedEngine(listeners: Map<string, ConnectivityHandler>) {
  const harness = __startWorkspaceSessionSyncForTest(input, makeDeps(listeners));
  // 让 start() 的 MAF bootstrap 微任务与 SSE 握手（subscribe → onOpen）跑完。
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return harness;
}

beforeEach(() => {
  useSessionRecoveryStore.getState().reset();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
  __disposeWorkspaceSessionSyncForTest(input);
});

describe("桌面离线确认不污染恢复呈现", () => {
  test("健康运行（active）在离线确认后不被翻成 waiting —— 不弹「连接已断开」假卡", async () => {
    const listeners = new Map<string, ConnectivityHandler>();
    const harness = await startConnectedEngine(listeners);
    try {
      useSessionRecoveryStore.getState().registerRun(workspaceId, sessionId, messageId);
      trackWorkspaceSessionSync(input, sessionId);
      expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("active");

      listeners.get("offline")?.();

      expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("active");
      expect(getSessionRecovery(workspaceId, sessionId)?.errorCategory).not.toBe("offline");
    } finally {
      harness.dispose();
    }
  });

  test("真实重试中的 waiting 记录只刷新离线倒计时，相位不变", async () => {
    const listeners = new Map<string, ConnectivityHandler>();
    const harness = await startConnectedEngine(listeners);
    try {
      useSessionRecoveryStore.getState().registerRun(workspaceId, sessionId, messageId);
      useSessionRecoveryStore.getState().schedule(workspaceId, sessionId, messageId, {
        failedAttempts: 1,
        nextRetryAt: Date.now() + 2_000,
        errorCategory: "network",
      });
      trackWorkspaceSessionSync(input, sessionId);
      const before = getSessionRecovery(workspaceId, sessionId);
      expect(before?.phase).toBe("waiting");

      listeners.get("offline")?.();

      const after = getSessionRecovery(workspaceId, sessionId);
      expect(after?.phase).toBe("waiting");
      expect(after?.errorCategory).toBe("offline");
      // 倒计时被刷新到 10s 档（desktopOfflineRecoveryRetryMs），而不是又造一条新恢复。
      expect((after?.nextRetryAt ?? 0) - Date.now()).toBeGreaterThan(9_000);
    } finally {
      harness.dispose();
    }
  });

  test("已耗尽（exhausted）的记录不被离线确认复活成等待重试", async () => {
    const listeners = new Map<string, ConnectivityHandler>();
    const harness = await startConnectedEngine(listeners);
    try {
      useSessionRecoveryStore.getState().registerRun(workspaceId, sessionId, messageId);
      useSessionRecoveryStore.getState().markExhausted(workspaceId, sessionId, messageId, "network");
      trackWorkspaceSessionSync(input, sessionId);
      expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("exhausted");

      listeners.get("offline")?.();

      expect(getSessionRecovery(workspaceId, sessionId)?.phase).toBe("exhausted");
    } finally {
      harness.dispose();
    }
  });

  test("无恢复记录的会话在离线确认后不会被凭空造出等待记录", async () => {
    const listeners = new Map<string, ConnectivityHandler>();
    const harness = await startConnectedEngine(listeners);
    try {
      trackWorkspaceSessionSync(input, sessionId);
      expect(getSessionRecovery(workspaceId, sessionId)).toBeNull();

      listeners.get("offline")?.();

      expect(getSessionRecovery(workspaceId, sessionId)).toBeNull();
    } finally {
      harness.dispose();
    }
  });
});
