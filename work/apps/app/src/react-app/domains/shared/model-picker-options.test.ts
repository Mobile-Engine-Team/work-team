import { describe, expect, test } from "bun:test";
import {
  autoModelTarget,
  isPickerSelectableModel,
  listDisabledCustomProviderIds,
  modelPickerPolicy,
  selectedModelLabel,
  withModelFeatureDescriptions,
  withModelRatios,
  withoutDuplicateAutoTarget,
} from "./model-picker-options";

describe("official auto picker entries", () => {
  const auto = { providerID: "mw-auto", modelID: "auto" };
  const moma = { providerID: "moma-coding-auto", modelID: "moma/coding-auto" };
  const other = { providerID: "juzhi-dsv4", modelID: "dsv4" };
  test("hides the duplicate only while the automatic entry is available", () => {
    expect(withoutDuplicateAutoTarget([auto, moma, other], moma)).toEqual([auto, other]);
    expect(withoutDuplicateAutoTarget([moma, other], moma)).toEqual([moma, other]);
  });
  test("retains non-target models and custom model identities", () => {
    const custom = { providerID: "juzhi-custom", modelID: "moma/coding-auto" };
    expect(withoutDuplicateAutoTarget([auto, other, custom], moma)).toEqual([auto, other, custom]);
  });
  test("hides the resolved VIP target and retains coding-auto", () => {
    expect(withoutDuplicateAutoTarget([auto, moma, other], other)).toEqual([auto, moma]);
    expect(withoutDuplicateAutoTarget([moma, other], other)).toEqual([moma, other]);
    expect(withoutDuplicateAutoTarget([auto, moma, other], null)).toEqual([auto, moma, other]);
  });
  test("reads the enabled builtin Auto target from redacted IPC metadata", () => {
    const model = {
      id: "mw-auto", modelId: "auto", name: "Auto", baseUrl: "", apiKey: "",
      enabled: true, builtin: true,
      auth: { type: "gateway", appId: "", appKey: "", capability: "", apiKey: "", host: "",
        autoTargetProviderId: other.providerID, autoTargetModelId: other.modelID },
    } satisfies import("../auth/mobilework-client").ModelConfig;
    expect(autoModelTarget([model])).toEqual(other);
    expect(autoModelTarget([{ ...model, enabled: false }])).toBeNull();
    expect(autoModelTarget([{ ...model, builtin: false }])).toBeNull();
    expect(autoModelTarget([{ ...model, auth: undefined }])).toBeNull();
    const coding = { ...model, id: moma.providerID, modelId: moma.modelID, officialRemote: true, hiddenFromPicker: true };
    const policy = modelPickerPolicy([model, coding]);
    const secondVip = { providerID: "vip-second", modelID: "vip-2" };
    const custom = { providerID: "custom", modelID: moma.modelID };
    const options = [auto, moma, other, secondVip, custom];
    expect(withoutDuplicateAutoTarget(options, policy.target, policy.hiddenModels)).toEqual([auto, secondVip, custom]);
    expect(withoutDuplicateAutoTarget([moma, other], null, policy.hiddenModels)).toEqual([other]);
    expect(modelPickerPolicy([{ ...coding, officialRemote: false }]).hiddenModels).toEqual([]);
  });
  test("hidden legacy selections retain their label and saved labels survive a failed refresh", () => {
    const previous = { model: "moma-coding-auto/moma/coding-auto", modelLabel: "MoMA · auto" };
    const all = [{ ...moma, value: previous.model, label: "auto" }, { ...auto, value: "mw-auto/auto", label: "自动" }];
    expect(withoutDuplicateAutoTarget(all, moma)).toHaveLength(1);
    expect(selectedModelLabel(all, previous.model, previous)).toBe("auto");
    expect(selectedModelLabel([], previous.model, previous)).toBe("MoMA · auto");
    expect(selectedModelLabel([], "different", previous)).toBeUndefined();
    expect(selectedModelLabel([], "", previous)).toBeUndefined();
    expect(selectedModelLabel([], "missing")).toBeUndefined();
  });
  test("attaches remote feature descriptions without changing models that have none", () => {
    const remote = {
      id: other.providerID,
      modelId: other.modelID,
      name: "DeepSeek V4",
      baseUrl: "https://example.test/v1",
      apiKey: "",
      enabled: true,
      officialRemote: true,
      featureDesc: "擅长复杂推理",
    } satisfies import("../auth/mobilework-client").ModelConfig;
    const policy = modelPickerPolicy([remote]);
    // withModelFeatureDescriptions 的返回类型跟着入参元素类型走（<T ...>(options: readonly T[]): T[]），
    // 所以入参要带上可选字段；生产调用方传的是 ModelOption，本来就有 featureDescription。
    const options: Array<{ providerID: string; modelID: string; featureDescription?: string }> = [other, moma];
    expect(withModelFeatureDescriptions(options, policy.featureDescriptions)).toEqual([
      { ...other, featureDescription: "擅长复杂推理" },
      moma,
    ]);
  });
  test("attaches cloud model ratios to matching options only", () => {
    const remote = {
      id: "moma-vip-dsv4-flash",
      modelId: "moma-vip-dsv4-flash",
      name: "MoMA · dsv4-flash",
      baseUrl: "https://example.test/v1",
      apiKey: "",
      enabled: true,
      officialRemote: true,
      modelRatio: 0.31,
    } satisfies import("../auth/mobilework-client").ModelConfig;
    const custom = {
      id: "custom-a",
      modelId: "custom-model",
      name: "Custom",
      baseUrl: "https://example.test/v1",
      apiKey: "",
      enabled: true,
      // 自定义模型即使误带 modelRatio 也不进倍率表（非 officialRemote）。
      modelRatio: 9.99,
    } satisfies import("../auth/mobilework-client").ModelConfig;
    const policy = modelPickerPolicy([remote, custom]);
    expect(policy.modelRatios.size).toBe(1);
    const vip = { providerID: remote.id, modelID: remote.modelId };
    const auto = { providerID: "mw-auto", modelID: "auto" };
    const options: Array<{ providerID: string; modelID: string; modelRatio?: number }> = [vip, auto];
    expect(withModelRatios(options, policy.modelRatios)).toEqual([
      { ...vip, modelRatio: 0.31 },
      auto,
    ]);
    expect(withModelRatios(options, undefined)).toEqual(options);
  });
});

describe("listDisabledCustomProviderIds", () => {
  test("collects only non-builtin models with enabled === false", () => {
    expect(
      [...listDisabledCustomProviderIds([
        { id: "custom-a", builtin: false, enabled: false },
        { id: "custom-b", builtin: false, enabled: true },
        { id: "mw-auto", builtin: true, enabled: false },
        { id: "custom-c", builtin: false, enabled: false },
      ])].sort(),
    ).toEqual(["custom-a", "custom-c"]);
  });
});

describe("isPickerSelectableModel", () => {
  const auto = { providerID: "mw-auto", modelID: "auto" };
  const kimi = { providerID: "kimi", modelID: "kimi.5" };
  test("rejects catalog-delisted models even when the runtime still lists them", () => {
    expect(isPickerSelectableModel(kimi, [auto, kimi], [kimi])).toBe(false);
    expect(isPickerSelectableModel(kimi, [auto, kimi])).toBe(true);
    expect(isPickerSelectableModel(kimi, [auto])).toBe(false);
    expect(isPickerSelectableModel(null, [kimi])).toBe(false);
  });
});
