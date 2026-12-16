import assert from "node:assert/strict";
import test from "node:test";
import { buildModelPickerCatalog, buildRemoteModelCatalog, configuredModelIsEngineServed, isSelectableSavedCustomModel,
  modelPickerPolicy, withoutDuplicateAutoTarget } from "./model-picker.mjs";

const autoRef = { providerID: "mw-auto", modelID: "auto" };
const model = (id, fields = {}) => ({ id, name: `系列 · ${id}`, modelId: id,
  baseUrl: "https://private.example/v1", apiKey: "private-api-key", enabled: true, ...fields });

test("官方自动目标和隐藏项与桌面选择器共用同一过滤", () => {
  const vip = model("vip", { builtin: true, officialRemote: true, featureDesc: "长文本推理" });
  const coding = model("coding", { builtin: true, officialRemote: true, hiddenFromPicker: true });
  const auto = model("mw-auto", { builtin: true, modelId: "auto", auth: {
    type: "gateway", autoTargetProviderId: "vip", autoTargetModelId: "vip", appKey: "private-signature",
  } });
  const configured = [auto, vip, coding, model("ordinary", { builtin: true })];
  const policy = modelPickerPolicy(configured, autoRef.providerID);
  const result = buildModelPickerCatalog(configured, [], autoRef, "自定义模型");
  assert.deepEqual(result.map((option) => option.providerID), ["mw-auto", "ordinary"]);
  assert.deepEqual(withoutDuplicateAutoTarget([autoRef, policy.target], policy.target, [], autoRef), [autoRef]);
  assert.deepEqual(withoutDuplicateAutoTarget([policy.target], policy.target, [], autoRef), [policy.target]);
  assert.equal(policy.featureDescriptions.get("vip/vip"), "长文本推理");
});

test("已存自定义无 key 模型仍可选，禁用和空配置不进入目录", () => {
  const custom = model("custom", { apiKey: "", name: "用户模型名称" });
  assert.equal(isSelectableSavedCustomModel(custom), true);
  assert.equal(configuredModelIsEngineServed(custom), false);
  const result = buildModelPickerCatalog([
    custom, model("disabled", { enabled: false }), model("empty-url", { baseUrl: "" }),
    model("empty-model", { modelId: "" }), model("empty-key-official", { builtin: true, apiKey: "" }),
  ], [], autoRef, "自定义模型");
  assert.deepEqual(result, [{ providerID: "custom", modelID: "custom", title: "用户模型名称",
    providerName: "自定义模型", source: "custom" }]);
});

test("签名认证与纯 Bearer 使用同一引擎服务判据", () => {
  for (const type of ["gateway", "panzhi", "juzhi"]) {
    assert.equal(configuredModelIsEngineServed(model(type, { apiKey: "", auth: { type } })), true);
  }
  assert.equal(configuredModelIsEngineServed(model("bearer", { apiKey: "", auth: { type: "bearer" } })), false);
});

test("目录白名单剥离所有配置和原生认证的额外字段，原生去重", () => {
  const secret = model("custom", { auth: { type: "bearer", apiSecret: "private-secret" },
    password: "private-password", accessToken: "private-token" });
  const native = { providerID: "openai", modelID: "native", title: "原生模型", providerName: "OpenAI",
    apiKey: "native-private-key", auth: { access: "native-private-token" } };
  const result = buildModelPickerCatalog([secret], [native, native], autoRef, "自定义模型");
  assert.equal(result.length, 2);
  for (const option of result) {
    assert.deepEqual(Object.keys(option).sort(), ["modelID", "providerID", "providerName", "source", "title"]);
  }
  assert.doesNotMatch(JSON.stringify(result), /private|baseUrl|apiKey|auth|password/);
});

test("手机完整目录保留 Auto 目标和桌面隐藏项，三个展示标记仅来自官方模型元数据", () => {
  const configured = [
    model("mw-auto", { name: "智能推荐 · 自动", builtin: true, modelId: "auto", isVipModel: true,
      isAuto: true, isFallback: true,
      auth: { type: "gateway", autoTargetProviderId: "vip", autoTargetModelId: "vip" } }),
    model("vip", { builtin: true, officialRemote: true, isVipModel: true, isAuto: false,
      isFallback: true, featureDesc: "VIP 推理" }),
    model("coding", { builtin: true, officialRemote: true, hiddenFromPicker: true, isVipModel: false,
      isAuto: true, isFallback: false }),
    model("ordinary", { builtin: true, isVipAccount: true }),
    model("custom", { apiKey: "", name: "用户模型", isVipModel: true, isAuto: true, isFallback: true }),
  ];
  const native = { providerID: "native", modelID: "native-model", title: "原生模型", providerName: "原生供应商",
    isVip: true, isVipModel: true, isAuto: true, isFallback: true, apiKey: "private-native-key" };
  assert.deepEqual(buildModelPickerCatalog(configured, [native], autoRef, "自定义模型")
    .map((option) => option.providerID), ["mw-auto", "ordinary", "custom", "native"]);
  const remote = buildRemoteModelCatalog(configured, [native, native], "自定义模型");
  assert.deepEqual(remote, [
    { providerID: "mw-auto", modelID: "auto", title: "自动", providerName: "智能推荐", source: "official",
      isVip: true, isAuto: true, isFallback: true },
    { providerID: "vip", modelID: "vip", title: "vip", providerName: "系列", source: "official",
      featureDescription: "VIP 推理", isVip: true, isAuto: false, isFallback: true },
    { providerID: "coding", modelID: "coding", title: "coding", providerName: "系列", source: "official",
      isVip: false, isAuto: true, isFallback: false },
    { providerID: "ordinary", modelID: "ordinary", title: "ordinary", providerName: "系列", source: "official",
      isVip: false, isAuto: false, isFallback: false },
    { providerID: "custom", modelID: "custom", title: "用户模型", providerName: "自定义模型", source: "custom",
      isVip: false, isAuto: false, isFallback: false },
    { providerID: "native", modelID: "native-model", title: "原生模型", providerName: "原生供应商", source: "native",
      isVip: false, isAuto: false, isFallback: false },
  ]);
  assert.doesNotMatch(JSON.stringify(remote), /private|baseUrl|apiKey|auth|isVipAccount|isVipModel/);
});

test("手机完整目录仍排除禁用、无效及缺 Bearer 凭据的官方模型", () => {
  const configured = [model("disabled", { builtin: true, enabled: false, isVipModel: true }),
    model("empty-url", { builtin: true, baseUrl: "" }), model("empty-model", { builtin: true, modelId: "" }),
    model("empty-key", { builtin: true, apiKey: "" }),
    model("custom", { apiKey: "", isVipModel: true }),
    model("signature", { builtin: true, apiKey: "", isVipModel: false, auth: { type: "gateway" } })];
  assert.deepEqual(buildRemoteModelCatalog(configured, [], "自定义模型"), [
    { providerID: "signature", modelID: "signature", title: "signature", providerName: "系列", source: "official",
      isVip: false, isAuto: false, isFallback: false },
    { providerID: "custom", modelID: "custom", title: "系列 · custom", providerName: "自定义模型", source: "custom",
      isVip: false, isAuto: false, isFallback: false },
  ]);
});

test("配置明确禁用的同一引用不被原生残留补回，独立原生引用仍可用", () => {
  const configured = [model("native", { modelId: "disabled", enabled: false })];
  const native = [
    { providerID: "native", modelID: "disabled", title: "原生残留", providerName: "原生供应商" },
    { providerID: "native", modelID: "other", title: "同供应商其它模型", providerName: "原生供应商" },
    { providerID: "unconfigured", modelID: "available", title: "独立原生模型", providerName: "独立供应商" },
  ];
  // 桌面原有行为保持不变，手机的可用性复验拒绝明确禁用的同一引用。
  assert.deepEqual(buildModelPickerCatalog(configured, native, autoRef, "自定义模型")
    .map((option) => option.modelID), ["disabled", "other", "available"]);
  assert.deepEqual(buildRemoteModelCatalog(configured, native, "自定义模型"), [
    { ...native[1], source: "native", isVip: false, isAuto: false, isFallback: false },
    { ...native[2], source: "native", isVip: false, isAuto: false, isFallback: false },
  ]);
});
