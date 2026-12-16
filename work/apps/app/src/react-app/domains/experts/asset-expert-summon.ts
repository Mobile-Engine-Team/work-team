import { captureIdentityGuard, qualifyIdentityResult } from "@/app/lib/execution-identity";
import type {
  PresetAssetInstallationIdentity,
  PresetAssetInstallationStatus,
} from "../auth/mobilework-client";
import { isEngineReloadCancelledError } from "@/react-app/kernel/engine-reload-cancelled";
import { UNKNOWN_ASSET_PACKAGE_VERSION } from "./install-from-asset-package";
import type { AssetPackageProgress } from "./install-from-asset-package";
import type { ExpertSummonOutcome } from "./expert-summon-runtime";

export type AssetExpertSummonInput = {
  assetId: string;
  packageVersion: string;
  workspaceRoot: string;
  /** 仅作 slug 兜底（包内 expert.json 无 slug 的老包），见 PRD Phase 1 slug 链。 */
  assetName?: string;
  onProgress?: (progress: AssetPackageProgress) => void;
};

export type AssetExpertSummonDependencies = {
  inspect: (
    workspaceRoot: string,
    assetId: string,
    packageVersion: string,
  ) => Promise<PresetAssetInstallationStatus>;
  install: (
    assetId: string,
    workspaceRoot: string,
    packageVersion: string,
    onProgress?: (progress: AssetPackageProgress) => void,
    options?: { assetName?: string },
  ) => Promise<{ primaryAgentId?: string }>;
  verifyRuntime: (workspaceRoot: string, primaryAgentId: string) => Promise<ExpertSummonOutcome>;
  finalize: (
    workspaceRoot: string,
    installation: PresetAssetInstallationIdentity,
    runtimePrimaryAgentId: string,
  ) => Promise<PresetAssetInstallationStatus>;
};

function requiredPrimaryAgentId(value: string | undefined): string {
  const primaryAgentId = value?.trim() ?? "";
  if (!primaryAgentId) throw new Error("专家安装包缺少 primary Agent，无法完成召唤。");
  return primaryAgentId;
}

function installationStatusError(
  status: PresetAssetInstallationStatus,
  fallbackMessage: string,
): Error {
  const error = new Error(status.error?.trim() || fallbackMessage);
  return Object.assign(error, {
    ...(status.errorId ? { errorId: status.errorId } : {}),
    ...(status.code?.trim() ? { code: status.code.trim() } : {}),
    ...(status.causeCode?.trim() ? { causeCode: status.causeCode.trim() } : {}),
    ...(status.errorCode?.trim() ? { errorCode: status.errorCode.trim() } : {}),
  });
}

export async function prepareAssetExpertSummon(
  input: AssetExpertSummonInput,
  dependencies: AssetExpertSummonDependencies,
): Promise<{ primaryAgentId: string; reused: boolean }> {
  const assertCurrent = captureIdentityGuard();
  const assetId = input.assetId.trim();
  // 无版本资产归一化为哨兵版本，使其同样进入索引复用体系（见常量注释）。
  const packageVersion = input.packageVersion.trim() || UNKNOWN_ASSET_PACKAGE_VERSION;
  const workspaceRoot = input.workspaceRoot.trim();
  if (!assetId) throw new Error("资产 ID 为空，无法召唤专家。");
  if (!workspaceRoot) throw new Error("当前工作空间没有本地路径，无法召唤专家。");

  if (packageVersion) {
    const inspected = await qualifyIdentityResult(dependencies.inspect(workspaceRoot, assetId, packageVersion), assertCurrent);
    if (!inspected.ok) {
      throw installationStatusError(inspected, "专家安装状态读回失败。");
    }
    if (inspected.installed && inspected.primaryAgentId?.trim()) {
      const primaryAgentId = inspected.primaryAgentId.trim();
      try {
        await qualifyIdentityResult(dependencies.verifyRuntime(workspaceRoot, primaryAgentId), assertCurrent);
        return { primaryAgentId, reused: true };
      } catch (error) {
      assertCurrent();
        // 用户点了「取消」：中止整个召唤，不能继续往下重装（否则会再弹一次窗）。
        if (isEngineReloadCancelledError(error)) throw error;
        // Hard verify failure（idle reload 后仍无 Agent / reload 失败）。
        // 0806 prompt 门禁返回 deferred 时不 throw，见 expert-summon-runtime。
      }
    }
  }

  input.onProgress?.({ phase: "downloading", label: "正在下载安装包…" });
  const installed = await qualifyIdentityResult(dependencies.install(
    assetId,
    workspaceRoot,
    packageVersion,
    input.onProgress,
    { ...(input.assetName?.trim() ? { assetName: input.assetName.trim() } : {}) },
  ), assertCurrent);
  const primaryAgentId = requiredPrimaryAgentId(installed.primaryAgentId);
  await qualifyIdentityResult(dependencies.verifyRuntime(workspaceRoot, primaryAgentId), assertCurrent);

  if (packageVersion) {
    const finalized = await qualifyIdentityResult(dependencies.finalize(
      workspaceRoot,
      { assetId, packageVersion, primaryAgentId },
      primaryAgentId,
    ), assertCurrent);
    if (!finalized.ok || !finalized.installed) {
      throw installationStatusError(finalized, "专家安装索引校验失败。");
    }
  }

  return { primaryAgentId, reused: false };
}
