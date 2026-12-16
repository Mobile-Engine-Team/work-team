import { describe, expect, it } from "bun:test";

import {
  deriveProgressOverlaySteps,
  progressOverlayValueText,
  withPresetUpdateStep,
  type ProgressOverlayState,
} from "../src/react-app/shell/progress-overlay-model";

const state: ProgressOverlayState = {
  status: "running",
  title: "正在准备任务",
  steps: [
    { id: "prepare", label: "准备工作区", description: "正在检查工作区" },
    { id: "create", label: "创建任务", description: "正在创建任务" },
    { id: "send", label: "发送", description: "正在发送" },
  ],
  activeStepId: "create",
  errorTitle: null,
  errorMessage: null,
  actions: [],
};

describe("progress overlay model", () => {
  it("derives completed, active, and pending segments without a percentage", () => {
    expect(deriveProgressOverlaySteps(state).map((step) => step.status)).toEqual([
      "complete",
      "active",
      "pending",
    ]);
    expect(progressOverlayValueText(state)).toBe("第 2 步，共 3 步：创建任务");
    expect(progressOverlayValueText(state)).not.toContain("%");
  });

  it("keeps the failed step active in the accessible label", () => {
    const failed: ProgressOverlayState = {
      ...state,
      status: "error",
      errorTitle: "无法创建任务",
      errorMessage: "连接已断开",
      actions: [
        {
          id: "retry",
          label: "重试",
          variant: "primary",
          onSelect: () => undefined,
        },
      ],
    };
    expect(progressOverlayValueText(failed)).toBe("第 2 步，共 3 步：创建任务");
  });

  it("withPresetUpdateStep returns the original steps when no update is needed", () => {
    expect(withPresetUpdateStep(state.steps, { needed: false })).toBe(state.steps);
  });

  it("withPresetUpdateStep prepends the updating-resources step when needed", () => {
    const steps = withPresetUpdateStep(state.steps, { needed: true });
    expect(steps).toHaveLength(state.steps.length + 1);
    expect(steps[0]).toMatchObject({ id: "updating-resources" });
    expect(steps[0]?.label).toBe("下载最新资源");
    expect(steps.slice(1)).toEqual(state.steps);
  });
});
