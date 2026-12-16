import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { SandboxStatus } from "@/app/lib/engine-sandbox";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import {
  countRunningSandboxTasks,
  restartSandboxEngine,
  sandboxToggleNeedsEngineRestart,
  setSandboxEngineRestartClientResolverForTests,
  waitForSandboxEngineApplied,
} from "./sandbox-engine-restart";

function status(effective: boolean): SandboxStatus {
  return {
    instanceId: "sandbox-engine-restart-test",
    supported: true,
    enabled: effective,
    effective,
    connection: { state: "ready", epoch: 0 },
    exceptions: [],
  };
}

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});

afterEach(() => {
  setSandboxEngineRestartClientResolverForTests(null);
});

describe("沙箱开关的引擎重启", () => {
  test("忙碌任务数与退出确认同口径：thinking/waiting/compacting 计入", () => {
    useSessionActivityStore.setState({
      recordsByWorkspaceId: {},
      statusesByWorkspaceId: {
        workspace: { thinking: "thinking", waiting: "waiting", compacting: "compacting", idle: "idle", error: "error" },
      },
    });
    expect(countRunningSandboxTasks()).toBe(3);
  });

  test("只有保存值与当前生效值不同才需要重启引擎", () => {
    expect(sandboxToggleNeedsEngineRestart(null, true)).toBe(false);
    expect(sandboxToggleNeedsEngineRestart(status(true), true)).toBe(false);
    expect(sandboxToggleNeedsEngineRestart(status(true), false)).toBe(true);
    expect(sandboxToggleNeedsEngineRestart(status(false), true)).toBe(true);
  });

  test("重启走 openwork-server 的托管引擎重启接口", async () => {
    let restarts = 0;
    setSandboxEngineRestartClientResolverForTests(async () => ({
      restartEngineRuntime: async () => {
        restarts += 1;
        return { managed: true, state: "restarting", attempts: { used: 0, max: 5 }, lastError: null };
      },
    }));
    await restartSandboxEngine();
    expect(restarts).toBe(1);
  });

  test("等待新引擎读到 effective；重启窗口内的失败会重试", async () => {
    let calls = 0;
    const client = {
      sandbox: {
        status: async () => {
          calls += 1;
          if (calls === 1) throw new Error("engine restarting");
          return status(calls >= 3);
        },
      },
    };
    expect(await waitForSandboxEngineApplied(client, true)).toBe(true);
    expect(calls).toBe(3);
  });
});
