import { AUTO_MODEL_REF, AUTO_PROVIDER_ID } from "@openwork/mobilework-paths/constants";

import type { ModelRef } from "@/app/types";
import type { ModelConfig } from "../auth/mobilework-client";
import { resolveWorkspaceModelSelection } from "../connections/workspace-model-selection";

/** 本机模型目录里存在且启用的自动入口（与会话端「自动」可用判据同源）。 */
export function automationAutoModelAvailable(
  models: readonly Pick<ModelConfig, "id" | "builtin" | "enabled">[],
): boolean {
  return models.some(
    (model) => model.id === AUTO_PROVIDER_ID && model.builtin && model.enabled !== false,
  );
}

/**
 * 已选的具体模型在目录加载完成后不在可选列表里，视为已下架。
 * 空选择表示自动，不算下架；目录还没回来时也不提前判下架。
 */
export function automationSelectedModelOffShelf(input: {
  model: string;
  modelsReady: boolean;
  availableValues: readonly string[];
}): boolean {
  const selected = input.model.trim();
  if (!selected || !input.modelsReady) return false;
  // 「自动」是兜底选择，不是具体模型，永远不会因为目录变化被判下架。
  if (selected === `${AUTO_MODEL_REF.providerID}/${AUTO_MODEL_REF.modelID}`) return false;
  return !input.availableValues.includes(selected);
}

/** 本地已启用自定义模型的 value（providerId/modelId），与 ModelSelect.savedCustom 同源。 */
export function listEnabledCustomModelValues(
  models: readonly Pick<ModelConfig, "id" | "modelId" | "builtin" | "enabled" | "baseUrl">[],
): string[] {
  return models
    .filter(
      (model) =>
        !model.builtin &&
        model.enabled &&
        model.id.trim().length > 0 &&
        model.baseUrl.trim().length > 0 &&
        model.modelId.trim().length > 0,
    )
    .map((model) => `${model.id}/${model.modelId}`);
}

/**
 * 刷新后的模型目录里仍然启用的模型。
 * 云端下架的官方模型不会留在这份目录里；引擎 /provider 还缓存着旧投影时也不能再选。
 * 本地刚重新启用、引擎尚未跟上的自定义模型仍算可选，避免误标「模型已下架」。
 */
export function automationSelectableModelValues(
  models: readonly Pick<ModelConfig, "id" | "modelId" | "builtin" | "enabled" | "baseUrl">[],
): string[] {
  const officialValues = models
    .filter(
      (model) =>
        model.builtin &&
        model.enabled !== false &&
        model.id.trim().length > 0 &&
        model.modelId.trim().length > 0,
    )
    .map((model) => `${model.id}/${model.modelId}`);
  return mergeAutomationAvailableModelValues({
    providerValues: officialValues,
    enabledCustomValues: listEnabledCustomModelValues(models),
  });
}

/**
 * 引擎 /provider 可选值 ∪ 本地已启用自定义模型。
 * 设置里刚重开自定义模型时投影可能尚未跟上，只信 /provider 会把任务误标「模型已下架」。
 */
export function mergeAutomationAvailableModelValues(input: {
  providerValues: readonly string[];
  enabledCustomValues: readonly string[];
}): string[] {
  const values = new Set(input.providerValues);
  for (const value of input.enabledCustomValues) {
    if (value.trim()) values.add(value);
  }
  return [...values];
}

/**
 * 云端下架且仍启用的任务。关闭方式与手动从开到关相同：调用方写入 enabled=false，
 * 不走数量校验。目录未就绪时不关，避免把仍可用的任务关掉。
 */
export function automationJobIdsToTurnOffForDelistedModel(
  jobs: readonly { id: string; enabled?: boolean; model?: string }[],
  availableValues: readonly string[] | null,
): string[] {
  if (availableValues === null) return [];
  return jobs
    .filter(
      (job) =>
        job.enabled !== false &&
        automationSelectedModelOffShelf({
          model: job.model ?? "",
          modelsReady: true,
          availableValues,
        }),
    )
    .map((job) => job.id);
}

/** 任务绑定的自定义模型是否在本地已停用（调度跳过用，不落库改 enabled）。 */
export function automationJobModelLocallyDisabled(
  model: string | undefined,
  disabledProviderIds: ReadonlySet<string>,
): boolean {
  const value = model?.trim();
  if (!value) return false;
  const slash = value.indexOf("/");
  if (slash <= 0) return false;
  return disabledProviderIds.has(value.slice(0, slash));
}

/**
 * 自动化任务未绑定模型（界面上显示「自动」）时，执行时到底发什么模型。
 *
 * 「自动」在会话端本就是一个引擎可见的身份（`mw-auto/auto`），实际模型由引擎侧
 * 自动路由决定；自动化沿用同一身份，**不再把它翻译成一个具体模型**——翻译只能依赖
 * 落盘的默认值或硬编码常量，两者都会随云端目录改名、换部署而失效（历史故障：
 * `Model not found: juzhi-dsv4/dsv4`）。
 *
 * 不满足「自动」条件时（远程工作区，或本机没有可用的自动入口），按 MODEL-4 的既有
 * 回退顺序在当前可用目录里挑一个真实存在的模型；一个都没有就不指定模型，交给引擎
 * 默认。候选过滤与所有回退顺序都复用 `resolveWorkspaceModelSelection`，不另写一套。
 */
export function resolveAutomationAutoModel(input: {
  /** 桌面端 + 本地工作区：与会话端「自动」可用条件同源。 */
  autoAllowed: boolean;
  /** 本机模型目录里存在且启用的自动入口。 */
  autoAvailable: boolean;
  workspaceId: string;
  workspaceModel: ModelRef | null;
  globalDefault: ModelRef | null;
  runtimeDefault: ModelRef | null;
  options: readonly ModelRef[];
}): { model: ModelRef | null; kind: "auto" | "fallback" | "engine-default" } {
  if (input.autoAllowed && input.autoAvailable) {
    return { model: { ...AUTO_MODEL_REF }, kind: "auto" };
  }
  const workspaceModelById: Record<string, ModelRef> =
    input.workspaceId && input.workspaceModel
      ? { [input.workspaceId]: input.workspaceModel }
      : {};
  const model = resolveWorkspaceModelSelection({
    workspaceId: input.workspaceId,
    workspaceModelById,
    globalDefault: input.globalDefault,
    runtimeDefault: input.runtimeDefault,
    options: [...input.options],
  });
  return model
    ? { model, kind: "fallback" }
    : { model: null, kind: "engine-default" };
}
