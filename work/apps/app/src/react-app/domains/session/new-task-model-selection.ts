import { AUTO_MODEL_REF, isAutoModelRef } from "@openwork/mobilework-paths/constants";

import type { ModelRef } from "@/app/types";
import { resolveWorkspaceModelSelection } from "@/react-app/domains/connections/workspace-model-selection";
import { isPickerSelectableModel } from "@/react-app/domains/shared/model-picker-options";

type WorkspaceType = "local" | "remote" | null | undefined;

function isAvailable(model: ModelRef, options: ModelRef[]): boolean {
  return isPickerSelectableModel(model, options);
}

export function isSelectedModelDelisted(input: {
  model: ModelRef | null;
  ready: boolean;
  options: readonly ModelRef[];
  hiddenModels?: readonly ModelRef[];
  providerBlocked?: boolean;
  /**
   * 本地 models.json 已停用的自定义 provider id。
   * 引擎 /provider 尚未跟上时选项表里可能仍有该模型，必须与 ModelSelect /
   * 自动化弹窗一样立刻视为下架，否则首页工具栏会继续按 modelID 拼显示名。
   */
  disabledProviderIds?: ReadonlySet<string>;
}): boolean {
  if (!input.ready || !input.model?.providerID || !input.model.modelID) return false;
  if (input.disabledProviderIds?.has(input.model.providerID)) return true;
  return (
    Boolean(input.providerBlocked) ||
    !isPickerSelectableModel(input.model, input.options, input.hiddenModels)
  );
}

export function isComposerModelUnavailable(input: {
  model: ModelRef | null;
  ready: boolean;
  options: readonly ModelRef[];
  hiddenModels?: readonly ModelRef[];
  providerBlocked?: boolean;
  disabledProviderIds?: ReadonlySet<string>;
}): boolean {
  return !input.model || !input.ready || isSelectedModelDelisted(input);
}

function isAutoModel(model: ModelRef | null): boolean {
  return Boolean(model && isAutoModelRef(model));
}

export function isAutoModelAllowed(input: {
  isDesktop: boolean;
  workspaceType: WorkspaceType;
}): boolean {
  return input.isDesktop && input.workspaceType === "local";
}

export function filterAutoModelOptions<T extends ModelRef>(
  options: readonly T[],
  allowAuto: boolean,
): T[] {
  return allowAuto ? [...options] : options.filter((option) => !isAutoModelRef(option));
}

export function resolveNewTaskDraftDisplayModel(input: {
  explicitModel: ModelRef | null;
  rememberedModel: ModelRef | null;
  runtimeModel: ModelRef | null;
  isDesktop: boolean;
  workspaceType: WorkspaceType;
}): ModelRef | null {
  const autoAllowed = isAutoModelAllowed(input);
  if (input.explicitModel && (autoAllowed || !isAutoModel(input.explicitModel))) {
    return { ...input.explicitModel };
  }
  // 记忆模型:用户上次最后切换的模型(picker 选中即写入,无需发送)。
  // 仅做 auto 策略校验(与 explicitModel 同一闸门)。下架后仍保留该选择,
  // 由调用方标 modelUnavailable(工具栏「请选择模型」+ 禁用发送),
  // 而不是静默回落自动模型。首发 resolveNewTaskFirstSendModel 仍会跳过不可达记忆。
  if (input.rememberedModel && (autoAllowed || !isAutoModel(input.rememberedModel))) {
    // 只投影模型身份，存储记录中的 switchedAt 不属于模型请求契约。
    return {
      providerID: input.rememberedModel.providerID,
      modelID: input.rememberedModel.modelID,
    };
  }
  if (autoAllowed) {
    return { ...AUTO_MODEL_REF };
  }
  return input.runtimeModel && !isAutoModel(input.runtimeModel)
    ? { ...input.runtimeModel }
    : null;
}

export function resolveNewTaskFirstSendModel(input: {
  explicitModel: ModelRef | null;
  rememberedModel: ModelRef | null;
  isDesktop: boolean;
  workspaceType: WorkspaceType;
  workspaceId: string;
  workspaceModelById: Record<string, ModelRef>;
  globalDefault: ModelRef | null;
  runtimeDefault: ModelRef | null;
  options: ModelRef[];
}): ModelRef | null {
  const autoAllowed = isAutoModelAllowed(input);
  const availableOptions = filterAutoModelOptions(input.options, autoAllowed);
  // 与 explicitModel 不同:记忆模型不可达时静默降级到后续候选(用户没有在
  // 本次草稿里显式选它),而不是让首发报错。
  const rememberedCandidate =
    input.rememberedModel &&
    (autoAllowed || !isAutoModel(input.rememberedModel)) &&
    isAvailable(input.rememberedModel, availableOptions)
      ? input.rememberedModel
      : null;
  const candidate =
    input.explicitModel ??
    rememberedCandidate ??
    (autoAllowed
      ? AUTO_MODEL_REF
      : resolveWorkspaceModelSelection({
          workspaceId: input.workspaceId,
          workspaceModelById: input.workspaceModelById,
          globalDefault: input.globalDefault,
          runtimeDefault: input.runtimeDefault,
          options: availableOptions,
        }));
  if (!candidate || !isAvailable(candidate, availableOptions)) return null;
  return { providerID: candidate.providerID, modelID: candidate.modelID };
}

export function resolvePrecreatedSessionModel(input: {
  isDesktop: boolean;
  workspaceType: WorkspaceType;
}): { id: string; providerID: string } | undefined {
  if (!input.isDesktop || input.workspaceType !== "local") return undefined;
  return {
    id: AUTO_MODEL_REF.modelID,
    providerID: AUTO_MODEL_REF.providerID,
  };
}
