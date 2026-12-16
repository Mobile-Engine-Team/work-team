import { t } from "@/i18n";

export type ProgressOverlayStatus = "running" | "error";
export type ProgressOverlayStepStatus = "complete" | "active" | "pending";

export type ProgressOverlayStep = {
  id: string;
  label: string;
  description: string;
};

export type ProgressOverlayAction = {
  id: string;
  label: string;
  variant: "primary" | "secondary";
  onSelect: () => void | Promise<void>;
};

export type ProgressOverlayState = {
  status: ProgressOverlayStatus;
  title: string;
  steps: ProgressOverlayStep[];
  activeStepId: string;
  errorTitle: string | null;
  errorMessage: string | null;
  actions: ProgressOverlayAction[];
};

export type DerivedProgressOverlayStep = ProgressOverlayStep & {
  status: ProgressOverlayStepStatus;
};

export function activeProgressOverlayStepIndex(state: ProgressOverlayState): number {
  const index = state.steps.findIndex((step) => step.id === state.activeStepId);
  return index >= 0 ? index : 0;
}

export function deriveProgressOverlaySteps(
  state: ProgressOverlayState,
): DerivedProgressOverlayStep[] {
  const activeIndex = activeProgressOverlayStepIndex(state);
  return state.steps.map((step, index) => ({
    ...step,
    status: index < activeIndex ? "complete" : index === activeIndex ? "active" : "pending",
  }));
}

/**
 * 按「需更新」判定在首发步骤条首位插入「下载最新资源」步骤（PRD §4）。
 * needed=false 时原引用返回（零分配）；true 时新数组以 updating-resources 开头，
 * 后续步骤原样保留——浮层显示前判定完成，步骤数组出现即最终形态。
 * detail 非空时覆盖该步 description（下载字节进度实时刷新，PRD §4）。
 */
export function withPresetUpdateStep(
  steps: ProgressOverlayStep[],
  update: { needed: boolean; detail?: string },
): ProgressOverlayStep[] {
  if (!update.needed) return steps;
  const detail = update.detail?.trim();
  return [
    {
      id: "updating-resources",
      label: t("progress.send.updating_resources"),
      description: detail || t("progress.send.updating_resources_detail"),
    },
    ...steps,
  ];
}

export function progressOverlayValueText(state: ProgressOverlayState): string {
  const activeIndex = activeProgressOverlayStepIndex(state);
  const active = state.steps[activeIndex];
  return t("progress.step_count", {
    current: activeIndex + 1,
    total: state.steps.length,
    step: active?.label ?? state.title,
  });
}
