import { useAppStartup } from "./app-startup-controller";
/** @jsxImportSource react */
import { relaunchDesktopApp } from "@/app/lib/desktop";
import { t } from "@/i18n";
import { useAuth } from "../domains/auth/auth-provider";
import { StartupProgressOverlay } from "./startup-progress-overlay";
import { useBootOverlayVisible, useBootState } from "./boot-state";
import { BOOT_STEPS, type BootRecoveryActionId } from "./boot-state-model";
import type { ProgressOverlayAction, ProgressOverlayStep } from "./progress-overlay-model";

// 步骤定义的唯一事实源是 boot-state-model 的 BOOT_STEPS(报告 B8 双源合一),
// 这里只做 i18n 文案解析。
const STARTUP_STEPS: ProgressOverlayStep[] = BOOT_STEPS.map((step) => ({
  id: step.id,
  label: t(step.labelKey),
  description: t(step.descriptionKey),
}));

export function LoadingOverlay() {
  const startup = useAppStartup();
  const visible = useBootOverlayVisible();
  const auth = useAuth();
  const {
    status,
    activeStepId,
    detail,
    bootstrappingDetail,
    errorTitle,
    errorMessage,
    actions,
    retryTaskIndex,
    dismissTaskIndexError,
  } = useBootState();

  // 登录先行:未登录时(OIDC 登录页、登录态解析中)不显示启动遮罩——初始化
  // 序列要等登录成功后才启动,遮罩也只在那之后才有意义。
  if (!visible || auth.status !== "signed-in") return null;

  const reloadClient = () => startup.retry();
  const restartEngine = () => startup.retry(true);
  const actionFor = (id: BootRecoveryActionId): ProgressOverlayAction => {
    if (id === "restart-app") {
      return {
        id,
        label: t("progress.action.restart_app"),
        variant: "secondary",
        onSelect: relaunchDesktopApp,
      };
    }
    if (id === "restart-engine") {
      return {
        id,
        label: t("progress.action.restart_engine"),
        variant: "secondary",
        onSelect: restartEngine,
      };
    }
    if (id === "reload-tasks") {
      return {
        id,
        label: t("progress.action.reload_tasks"),
        variant: "primary",
        onSelect: retryTaskIndex,
      };
    }
    if (id === "enter-app") {
      return {
        id,
        label: t("progress.action.enter_app"),
        variant: "secondary",
        onSelect: dismissTaskIndexError,
      };
    }
    return {
      id,
      label: t(id === "reconnect" ? "progress.action.reconnect" : "progress.action.retry"),
      variant: "primary",
      onSelect: reloadClient,
    };
  };

  // detail(如「正在重试启动工作区…」)直接替换当前步骤名,进度文案更贴近实际状态。
  // bootstrappingDetail(boot 后窗口期的带外文案,如首启补建默认工作区)优先于
  // 步骤 detail —— 它不占用步骤轴,但展示语义相同。
  const labelOverride = bootstrappingDetail ?? detail;
  const steps = labelOverride
    ? STARTUP_STEPS.map((step) =>
        step.id === activeStepId ? { ...step, label: labelOverride } : step,
      )
    : STARTUP_STEPS;

  return (
    <StartupProgressOverlay
      state={{
        status: status === "error" ? "error" : "running",
        title: t("progress.startup.title"),
        steps,
        activeStepId,
        errorTitle,
        errorMessage,
        actions: actions.map(actionFor),
      }}
    />
  );
}
