import { afterEach, describe, expect, test } from "bun:test";

import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import {
  isWorkspaceBusy,
  requestEngineReload,
  useEngineReloadStore,
} from "./engine-reload";

/**
 * 联合回归：0806 session-run 状态机 + 自动化 run 保护 + 统一 reload 门禁。
 * 覆盖 PR #586 审查提出的「双轨 busy / guard / activate 跳过」重构目标。
 */
const WS = "ws_auto";
const SES = "ses_auto";

afterEach(() => {
  useEngineReloadStore.setState({
    prompt: null,
    deferredReloads: {},
  });
  useSessionActivityStore.setState({
    recordsByWorkspaceId: {},
    statusesByWorkspaceId: {},
  });
});

describe("自动化 run + 0806 状态机联合回归", () => {
  test("automation beginRun 后 isWorkspaceBusy 为 true，reconcile 不清除", () => {
    const activity = useSessionActivityStore.getState();
    activity.beginRun(WS, SES, `automation:${SES}`);
    activity.markRunSubmitted(WS, SES, `automation:${SES}`);

    expect(isWorkspaceBusy(WS)).toBe(true);

    activity.reconcileWorkspaceBusy(WS, new Set());
    expect(useSessionActivityStore.getState().getStatus(WS, SES)).toBe("thinking");
  });

  test("自动化 run 期间技能 defer reload 入队，completeRun 后可 drain", async () => {
    const activity = useSessionActivityStore.getState();
    activity.beginRun(WS, SES, `automation:${SES}`);
    activity.markRunSubmitted(WS, SES, `automation:${SES}`);

    await requestEngineReload(WS, { mode: "defer" });
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toContain(WS);

    activity.completeRun(WS, SES, `automation:${SES}`);
    expect(isWorkspaceBusy(WS)).toBe(false);
  });
});
