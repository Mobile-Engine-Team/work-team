import type {
  MobileWorkSkillCreatorMigrationInspectionResult,
  SkillInstallResult,
  SkillPackageInspectionResult,
} from "../auth/mobilework-client";
import {
  prepareMobileWorkSkillCreatorRuntime,
  type MobileWorkSkillCreatorRuntimeDependencies,
} from "./mobilework-skill-creator-runtime";

export type MobileWorkSkillCreatorPreparationStage = "checking" | "installing" | "registering";

export type MobileWorkSkillCreatorPreparationResult =
  | { status: "ready" }
  | { status: "conflict"; valid: boolean; legacy: boolean }
  | { status: "error"; error: string };

export type MobileWorkSkillCreatorEntryPreparationResult =
  | MobileWorkSkillCreatorPreparationResult
  | { status: "cancelled" }
  | { status: "busy" };

export type MobileWorkSkillCreatorPreparationDependencies = {
  inspect: () => Promise<SkillPackageInspectionResult>;
  inspectMigration?: () => Promise<MobileWorkSkillCreatorMigrationInspectionResult>;
  install: (overwrite: boolean) => Promise<SkillInstallResult>;
  migrateLegacy?: (mode: "existing" | "bundled") => Promise<SkillInstallResult>;
  reconcile: () => Promise<void>;
};

export type MobileWorkSkillCreatorEntryPreparationDependencies =
  MobileWorkSkillCreatorPreparationDependencies
  & MobileWorkSkillCreatorRuntimeDependencies
  & {
    completeHandoff: () => void;
  };

export type MobileWorkSkillCreatorWorkspaceResult =
  | { ok: true; root: string }
  | { ok: false; reason: "remote" | "missing" };

const DEFAULT_ERROR = "MobileWork 技能创建器准备失败，请稍后重试。";
const REGISTRY_ERROR = "MobileWork 技能创建器已就绪，但未能刷新“已安装技能”列表。请重试。";

export function createMobileWorkSkillCreatorPreparationRunner(
  dependencies: MobileWorkSkillCreatorEntryPreparationDependencies,
): (
  onStage?: (stage: MobileWorkSkillCreatorPreparationStage) => void,
) => Promise<MobileWorkSkillCreatorEntryPreparationResult> {
  let preparing = false;
  return async (onStage = () => undefined) => {
    if (preparing) return { status: "busy" };
    preparing = true;
    try {
      const runtimeReady = await prepareMobileWorkSkillCreatorRuntime(dependencies);
      if (!runtimeReady) return { status: "cancelled" };
      const result = await prepareMobileWorkSkillCreator({
        inspect: dependencies.inspect,
        inspectMigration: dependencies.inspectMigration,
        install: dependencies.install,
        migrateLegacy: dependencies.migrateLegacy,
        reconcile: dependencies.reconcile,
      }, onStage);
      if (result.status !== "ready") return result;
      const verification = await dependencies.inspect();
      if (!verification.ok) {
        return {
          status: "error",
          error: verification.error || "MobileWork 技能创建器准备后读回失败。",
        };
      }
      if (
        !verification.installed
        || !verification.valid
        || !verification.aligned
      ) {
        return {
          status: "error",
          error: "MobileWork 技能创建器准备后读回失败。",
        };
      }
      dependencies.completeHandoff();
      return result;
    } catch (error) {
      return {
        status: "error",
        error: error instanceof Error ? error.message : DEFAULT_ERROR,
      };
    } finally {
      preparing = false;
    }
  };
}

export async function resolveMobileWorkSkillCreatorWorkspace(
  workspaceType: string | undefined,
  currentRoot: string,
  resolveRoot: () => Promise<string>,
): Promise<MobileWorkSkillCreatorWorkspaceResult> {
  if (workspaceType === "remote") return { ok: false, reason: "remote" };
  const root = currentRoot || (await resolveRoot());
  return root ? { ok: true, root } : { ok: false, reason: "missing" };
}

function installError(result: SkillInstallResult): string {
  return result.ok ? DEFAULT_ERROR : result.error || DEFAULT_ERROR;
}

async function reconcile(
  dependencies: MobileWorkSkillCreatorPreparationDependencies,
  onStage: (stage: MobileWorkSkillCreatorPreparationStage) => void,
): Promise<MobileWorkSkillCreatorPreparationResult> {
  onStage("registering");
  try {
    await dependencies.reconcile();
    return { status: "ready" };
  } catch (error) {
    return {
      status: "error",
      error: error instanceof Error ? error.message : REGISTRY_ERROR,
    };
  }
}

export async function prepareMobileWorkSkillCreator(
  dependencies: MobileWorkSkillCreatorPreparationDependencies,
  onStage: (stage: MobileWorkSkillCreatorPreparationStage) => void = () => undefined,
): Promise<MobileWorkSkillCreatorPreparationResult> {
  try {
    onStage("checking");
    let inspection = await dependencies.inspect();
    if (!inspection.ok) return { status: "error", error: inspection.error || DEFAULT_ERROR };
    if (inspection.installed) {
      if (!inspection.valid) {
        return { status: "conflict", valid: false, legacy: false };
      }
      return inspection.aligned
        ? reconcile(dependencies, onStage)
        : restoreMobileWorkSkillCreator(dependencies, onStage);
    }

    const migration = await dependencies.inspectMigration?.();
    if (migration && !migration.ok) {
      return { status: "error", error: migration.error || DEFAULT_ERROR };
    }
    if (migration?.legacy?.installed) {
      if (!migration.legacy.valid || !migration.legacy.aligned) {
        return {
          status: "conflict",
          valid: migration.legacy.valid,
          legacy: true,
        };
      }
      if (!dependencies.migrateLegacy) {
        return { status: "error", error: DEFAULT_ERROR };
      }
      onStage("installing");
      const migrated = await dependencies.migrateLegacy("bundled");
      if (!migrated.ok) return { status: "error", error: installError(migrated) };
      return reconcile(dependencies, onStage);
    }
    onStage("installing");
    const installed = await dependencies.install(false);
    if (!installed.ok) {
      if (installed.errorCode !== "skill_already_exists") {
        return { status: "error", error: installError(installed) };
      }
      inspection = await dependencies.inspect();
      if (!inspection.ok) return { status: "error", error: inspection.error || DEFAULT_ERROR };
      if (!inspection.installed) return { status: "error", error: DEFAULT_ERROR };
      if (inspection.valid) {
        return inspection.aligned
          ? reconcile(dependencies, onStage)
          : restoreMobileWorkSkillCreator(dependencies, onStage);
      }
      return { status: "conflict", valid: false, legacy: false };
    }

    return reconcile(dependencies, onStage);
  } catch {
    return { status: "error", error: DEFAULT_ERROR };
  }
}

export async function restoreMobileWorkSkillCreator(
  dependencies: MobileWorkSkillCreatorPreparationDependencies,
  onStage: (stage: MobileWorkSkillCreatorPreparationStage) => void = () => undefined,
): Promise<MobileWorkSkillCreatorPreparationResult> {
  try {
    onStage("installing");
    const installed = await dependencies.install(true);
    if (!installed.ok) return { status: "error", error: installError(installed) };
    return reconcile(dependencies, onStage);
  } catch {
    return { status: "error", error: DEFAULT_ERROR };
  }
}

export async function continueWithInstalledMobileWorkSkillCreator(
  dependencies: MobileWorkSkillCreatorPreparationDependencies,
  onStage: (stage: MobileWorkSkillCreatorPreparationStage) => void = () => undefined,
  options: { legacy?: boolean } = {},
): Promise<MobileWorkSkillCreatorPreparationResult> {
  try {
    if (options.legacy) {
      if (!dependencies.migrateLegacy) {
        return { status: "error", error: DEFAULT_ERROR };
      }
      onStage("installing");
      const migrated = await dependencies.migrateLegacy("existing");
      if (!migrated.ok) return { status: "error", error: installError(migrated) };
      return reconcile(dependencies, onStage);
    }
    onStage("checking");
    const inspection = await dependencies.inspect();
    if (!inspection.ok) return { status: "error", error: inspection.error || DEFAULT_ERROR };
    if (!inspection.installed || !inspection.valid) {
      return { status: "error", error: DEFAULT_ERROR };
    }
    return reconcile(dependencies, onStage);
  } catch {
    return { status: "error", error: DEFAULT_ERROR };
  }
}
