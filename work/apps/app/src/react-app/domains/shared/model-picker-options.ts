import { AUTO_PROVIDER_ID, isAutoModelRef } from "@openwork/mobilework-paths/constants";
import type { ModelRef } from "@/app/types";
import type { ModelConfig } from "../auth/mobilework-client";

/** Read the same resolved target used by the signing proxy; never infer it from model names. */
export function autoModelTarget(models: readonly ModelConfig[]): ModelRef | null {
  const auto = models.find((model) => model.id === AUTO_PROVIDER_ID && model.builtin && model.enabled);
  const auth = auto?.auth;
  if (auth?.type !== "gateway" || !auth.autoTargetModelId || !auth.autoTargetProviderId) return null;
  return { providerID: auth.autoTargetProviderId, modelID: auth.autoTargetModelId };
}

export function modelPickerPolicy(models: readonly ModelConfig[]) {
  return {
    target: autoModelTarget(models),
    hiddenModels: models.filter((model) => model.officialRemote && model.hiddenFromPicker)
      .map((model) => ({ providerID: model.id, modelID: model.modelId })),
    featureDescriptions: new Map(
      models.flatMap((model) => {
        const featureDescription = model.officialRemote ? model.featureDesc?.trim() : "";
        return featureDescription
          ? [[`${model.id}/${model.modelId}`, featureDescription] as const]
          : [];
      }),
    ),
    modelRatios: new Map(
      models.flatMap((model) => {
        const modelRatio = model.officialRemote && typeof model.modelRatio === "number"
          ? model.modelRatio
          : undefined;
        return modelRatio !== undefined
          ? [[`${model.id}/${model.modelId}`, modelRatio] as const]
          : [];
      }),
    ),
  };
}

/** 本地已停用的自定义模型 provider id（与 ModelSelect / 自动化弹窗同源）。 */
export function listDisabledCustomProviderIds(
  models: readonly Pick<ModelConfig, "id" | "builtin" | "enabled">[],
): ReadonlySet<string> {
  return new Set(
    models
      .filter((model) => !model.builtin && model.enabled === false)
      .map((model) => model.id),
  );
}

export function isSameModelRef(left: ModelRef, right: ModelRef): boolean {
  return left.providerID === right.providerID && left.modelID === right.modelID;
}

/** True when the model is still in the connected runtime and not catalog-delisted. */
export function isPickerSelectableModel(
  model: ModelRef | null | undefined,
  options: readonly ModelRef[],
  hiddenModels: readonly ModelRef[] = [],
): boolean {
  if (!model?.providerID || !model.modelID) return false;
  if (hiddenModels.some((hidden) => isSameModelRef(hidden, model))) return false;
  return options.some((option) => isSameModelRef(option, model));
}

export function withModelFeatureDescriptions<T extends ModelRef & { featureDescription?: string }>(
  options: readonly T[],
  descriptions: ReadonlyMap<string, string> | undefined,
): T[] {
  if (!descriptions || descriptions.size === 0) return [...options];
  return options.map((option) => {
    const featureDescription = descriptions.get(`${option.providerID}/${option.modelID}`);
    return featureDescription ? { ...option, featureDescription } : option;
  });
}

/** 把云端目录的模型倍率挂到选择器选项上（key 与 featureDescriptions 同一来源：
 *  官方条目的 `id/modelId`；auto 条目经 defaultModels 继承目标模型的倍率）。
 *  倍率是纯展示字段，缺失即不挂，不影响任何选择逻辑。 */
export function withModelRatios<T extends ModelRef & { modelRatio?: number }>(
  options: readonly T[],
  ratios: ReadonlyMap<string, number> | undefined,
): T[] {
  if (!ratios || ratios.size === 0) return [...options];
  return options.map((option) => {
    const modelRatio = ratios.get(`${option.providerID}/${option.modelID}`);
    return modelRatio !== undefined ? { ...option, modelRatio } : option;
  });
}

/** Hide catalog exclusions and the duplicate target, retaining providers for old sessions. */
export function withoutDuplicateAutoTarget<T extends ModelRef>(options: readonly T[], target: ModelRef | null, hiddenModels: readonly ModelRef[] = []): T[] {
  const hidden = [...hiddenModels];
  if (target && options.some(isAutoModelRef)) hidden.push(target);
  return options.filter((option) => !hidden.some((model) => isSameModelRef(model, option)));
}

export function selectedModelLabel(options: readonly { value: string; label: string }[], value: string, previous?: { model?: string; modelLabel?: string }): string | undefined {
  if (!value) return undefined;
  return options.find((option) => option.value === value)?.label
    ?? (previous?.model === value ? previous.modelLabel : undefined);
}
