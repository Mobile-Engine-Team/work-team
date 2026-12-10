import type { EnsureExpertManagerSkillResult, InspectExpertManagerSkillResult } from "../auth/mobilework-client";

export type ExpertManagerIntent =
  | { kind: "expert" | "team"; action: "create" }
  | { kind: "expert" | "team"; action: "edit"; id: string };

export type ExpertManagerPreparationStage = "checking" | "copying" | "registering" | "complete";
export type ExpertManagerPreparationErrorCode =
  | NonNullable<EnsureExpertManagerSkillResult["errorCode"]>
  | "installation-cancelled"
  | "runtime-disabled"
  | "registry-failed"
  | "unknown";

export type PreparationResult =
  | { ok: true }
  | {
      ok: false;
      error: string;
      errorCode: ExpertManagerPreparationErrorCode;
      stage: ExpertManagerPreparationStage;
      recoveryPath?: string;
      busy?: boolean;
      cancelled?: boolean;
    };

export type ExpertManagerInstallationDependencies = {
  inspect: () => Promise<InspectExpertManagerSkillResult>;
  ensure: () => Promise<EnsureExpertManagerSkillResult>;
  reconcileRegistry: () => Promise<void>;
};

type EntryPreparationDependencies = ExpertManagerInstallationDependencies & {
  runtimeEnabled?: () => Promise<boolean>;
  confirmInstall?: () => boolean | Promise<boolean>;
  confirmRuntimeEnable?: () => boolean | Promise<boolean>;
  enableRuntime?: () => Promise<void>;
  completeHandoff: (intent: ExpertManagerIntent) => void;
};

type ConfirmedInstallationDependencies = ExpertManagerInstallationDependencies & {
  completeHandoff: (intent: ExpertManagerIntent) => void;
};

export function stageExpertManagerDraft(
  intent: ExpertManagerIntent,
  stage: (
    kind: "expert" | "team",
    options?: { action: "edit"; id: string },
  ) => void,
): void {
  if (intent.action === "edit") {
    stage(intent.kind, { action: "edit", id: intent.id });
    return;
  }
  stage(intent.kind);
}

export function expertManagerPreparationError(
  result?: Pick<EnsureExpertManagerSkillResult, "error" | "errorCode">,
): string {
  if (result?.errorCode === "desktop-required") return "请在 MobileWork 桌面端创建或修改专家。";
  return result?.error || "专家管理组件准备失败，请重试。";
}

export async function runExpertManagerInstallation(
  dependencies: ExpertManagerInstallationDependencies,
  onStage: (stage: ExpertManagerPreparationStage) => void = () => undefined,
  options: {
    inspection?: InspectExpertManagerSkillResult;
    afterEnsure?: () => Promise<void>;
  } = {},
): Promise<PreparationResult> {
  let stage: ExpertManagerPreparationStage = "checking";
  try {
    onStage(stage);
    const inspection = options.inspection ?? await dependencies.inspect();
    if (!inspection.ok) {
      return {
        ok: false,
        error: expertManagerPreparationError(inspection),
        errorCode: inspection.errorCode ?? "unknown",
        stage,
        ...(inspection.recoveryPath ? { recoveryPath: inspection.recoveryPath } : {}),
      };
    }
    stage = "copying";
    onStage(stage);
    const result = await dependencies.ensure();
    if (!result.ok) {
      return {
        ok: false,
        error: expertManagerPreparationError(result),
        errorCode: result.errorCode ?? "unknown",
        stage,
        ...(result.recoveryPath ? { recoveryPath: result.recoveryPath } : {}),
      };
    }
    await options.afterEnsure?.();
    stage = "registering";
    onStage(stage);
    await dependencies.reconcileRegistry();
    stage = "complete";
    onStage(stage);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : expertManagerPreparationError(),
      errorCode: stage === "registering" ? "registry-failed" : "unknown",
      stage,
    };
  }
}

export function createConfirmedExpertManagerInstallationRunner(
  dependencies: ConfirmedInstallationDependencies,
): (
  intent: ExpertManagerIntent,
  onStage?: (stage: ExpertManagerPreparationStage) => void,
) => Promise<PreparationResult> {
  let preparing = false;
  return async (intent, onStage = () => undefined) => {
    if (preparing) {
      return {
        ok: false,
        busy: true,
        error: "专家管理组件正在准备中。",
        errorCode: "unknown",
        stage: "checking",
      };
    }
    preparing = true;
    try {
      const result = await runExpertManagerInstallation(dependencies, onStage);
      if (!result.ok) return result;
      dependencies.completeHandoff(intent);
      return { ok: true };
    } finally {
      preparing = false;
    }
  };
}

export function createExpertManagerPreparationRunner(
  dependencies: EntryPreparationDependencies,
): (
  intent: ExpertManagerIntent,
  onStage?: (stage: ExpertManagerPreparationStage) => void,
) => Promise<PreparationResult> {
  let preparing = false;
  return async (intent, onStage = () => undefined) => {
    if (preparing) {
      return {
        ok: false,
        busy: true,
        error: "专家管理组件正在准备中。",
        errorCode: "unknown",
        stage: "checking",
      };
    }
    preparing = true;
    try {
      const inspection = await dependencies.inspect();
      if (!inspection.ok) {
        return {
          ok: false,
          error: expertManagerPreparationError(inspection),
          errorCode: inspection.errorCode ?? "unknown",
          stage: "checking",
          ...(inspection.recoveryPath ? { recoveryPath: inspection.recoveryPath } : {}),
        };
      }
      const installConfirmed = !inspection.healthy;
      if (
        installConfirmed
        && dependencies.confirmInstall
        && !(await dependencies.confirmInstall())
      ) {
        return {
          ok: false,
          cancelled: true,
          error: "已取消安装专家管理器。",
          errorCode: "installation-cancelled",
          stage: "checking",
        };
      }

      const runtimeWasEnabled = dependencies.runtimeEnabled
        ? await dependencies.runtimeEnabled()
        : true;
      let enableAfterInstall: (() => Promise<void>) | undefined;
      if (!runtimeWasEnabled) {
        if (installConfirmed) {
          if (!dependencies.enableRuntime) {
            return {
              ok: false,
              error: "无法启用专家管理器。",
              errorCode: "runtime-disabled",
              stage: "registering",
            };
          }
          enableAfterInstall = dependencies.enableRuntime;
        } else {
          if (
            dependencies.confirmRuntimeEnable
            && !(await dependencies.confirmRuntimeEnable())
          ) {
            return {
              ok: false,
              cancelled: true,
              error: "专家管理器保持停用。",
              errorCode: "runtime-disabled",
              stage: "checking",
            };
          }
          if (!dependencies.enableRuntime) {
            return {
              ok: false,
              error: "无法启用专家管理器。",
              errorCode: "runtime-disabled",
              stage: "registering",
            };
          }
          await dependencies.enableRuntime();
        }
      }
      const result = await runExpertManagerInstallation(
        dependencies,
        onStage,
        {
          inspection,
          ...(enableAfterInstall ? { afterEnsure: enableAfterInstall } : {}),
        },
      );
      if (!result.ok) return result;
      if (dependencies.runtimeEnabled && !(await dependencies.runtimeEnabled())) {
        return {
          ok: false,
          error: "专家管理器启用后读回失败。",
          errorCode: "runtime-disabled",
          stage: "registering",
        };
      }
      const verification = await dependencies.inspect();
      if (!verification.ok || !verification.installed || !verification.healthy) {
        return {
          ok: false,
          error: verification.error || "专家管理器准备后读回失败。",
          errorCode: verification.errorCode ?? "registry-failed",
          stage: "registering",
          ...(verification.recoveryPath ? { recoveryPath: verification.recoveryPath } : {}),
        };
      }
      dependencies.completeHandoff(intent);
      return { ok: true };
    } finally {
      preparing = false;
    }
  };
}

export async function prepareExpertManagerForSession({
  inspect,
  ensure,
  reconcileRegistry,
  reloadEngine,
  runtimeEnabled,
  confirmInstall,
  confirmRuntimeEnable,
  enableRuntime,
  shouldReload,
}: {
  inspect?: () => Promise<InspectExpertManagerSkillResult>;
  ensure: () => Promise<EnsureExpertManagerSkillResult>;
  reconcileRegistry: () => Promise<void>;
  reloadEngine: () => Promise<void>;
  runtimeEnabled?: () => Promise<boolean>;
  confirmInstall?: () => boolean | Promise<boolean>;
  confirmRuntimeEnable?: () => boolean | Promise<boolean>;
  enableRuntime?: () => Promise<void>;
  shouldReload?: (result: EnsureExpertManagerSkillResult) => boolean | Promise<boolean>;
}): Promise<boolean> {
  let installConfirmed = false;
  if (inspect) {
    const inspection = await inspect();
    if (!inspection.ok) throw new Error(expertManagerPreparationError(inspection));
    if (!inspection.healthy) {
      if (!(await confirmInstall?.())) return false;
      installConfirmed = true;
    }
  }

  const runtimeWasEnabled = runtimeEnabled ? await runtimeEnabled() : true;
  if (!runtimeWasEnabled && !installConfirmed) {
    if (!(await confirmRuntimeEnable?.())) return false;
    if (!enableRuntime) throw new Error("无法启用专家管理器。");
    await enableRuntime();
  }
  const result = await ensure();
  if (!result.ok) throw new Error(expertManagerPreparationError(result));
  if (!runtimeWasEnabled && installConfirmed) {
    if (!enableRuntime) throw new Error("无法启用专家管理器。");
    await enableRuntime();
  }
  await reconcileRegistry();
  if (!shouldReload || await shouldReload(result)) {
    await reloadEngine();
  }
  return true;
}
