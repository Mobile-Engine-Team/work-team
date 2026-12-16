/** 桌面与移动端模型目录共用的可用配置判据；只投影白名单字段。 */
export function isSelectableSavedCustomModel(model) {
  return !model.builtin && model.enabled && model.id.trim().length > 0
    && model.baseUrl.trim().length > 0 && model.modelId.trim().length > 0;
}

/** 与引擎投影的凭据类型判据一致；官方签名凭据不需要交给展示层。 */
export function configuredModelIsEngineServed(model) {
  const authType = model.auth?.type ?? "bearer";
  return authType === "panzhi" || authType === "juzhi" || authType === "gateway"
    || Boolean(String(model.apiKey ?? "").trim());
}

export function configuredModelPickerOption(model) {
  const name = String(model.name ?? "").trim();
  const separator = name.indexOf(" · ");
  return {
    providerID: model.id,
    modelID: model.modelId,
    title: separator < 0 ? model.modelId : name.slice(separator + 3).trim() || model.modelId,
    providerName: (separator < 0 ? name : name.slice(0, separator).trim()) || model.modelId,
  };
}

export function savedCustomModelPickerOption(model, providerName) {
  return { providerID: model.id, modelID: model.modelId, title: model.name, providerName };
}

function modelFeatureDescriptions(models) {
  return new Map(models.flatMap((model) => {
    const description = model.officialRemote ? model.featureDesc?.trim() : "";
    return description ? [[`${model.id}/${model.modelId}`, description]] : [];
  }));
}

export function modelPickerPolicy(models, autoProviderID) {
  const auto = models.find((model) => model.id === autoProviderID && model.builtin && model.enabled);
  const auth = auto?.auth;
  const target = auth?.type === "gateway" && auth.autoTargetModelId && auth.autoTargetProviderId
    ? { providerID: auth.autoTargetProviderId, modelID: auth.autoTargetModelId } : null;
  return {
    target,
    hiddenModels: models.filter((model) => model.officialRemote && model.hiddenFromPicker)
      .map((model) => ({ providerID: model.id, modelID: model.modelId })),
    featureDescriptions: modelFeatureDescriptions(models),
  };
}

export function isSameModelRef(left, right) {
  return left.providerID === right.providerID && left.modelID === right.modelID;
}

export function withoutDuplicateAutoTarget(options, target, hiddenModels, autoModel) {
  const hidden = [...hiddenModels];
  if (target && options.some((option) => isSameModelRef(option, autoModel))) hidden.push(target);
  return options.filter((option) => !hidden.some((model) => isSameModelRef(model, option)));
}

export function withModelFeatureDescriptions(options, descriptions) {
  if (!descriptions || descriptions.size === 0) return [...options];
  return options.map((option) => {
    const featureDescription = descriptions.get(`${option.providerID}/${option.modelID}`);
    return featureDescription ? { ...option, featureDescription } : option;
  });
}

/** 原生目录已在宿主按当前运行环境与认证过滤，不携带凭据。 */
function buildBaseModelCatalog(models, nativeOptions, customProviderName) {
  const options = models.filter((model) => model.enabled && model.baseUrl.trim() && model.modelId.trim()
    && configuredModelIsEngineServed(model)).map((model) => ({
    ...configuredModelPickerOption(model), source: model.builtin ? "official" : "custom",
  }));
  for (const model of models.filter(isSelectableSavedCustomModel)) {
    if (!options.some((option) => option.providerID === model.id && option.modelID === model.modelId)) {
      options.push({ ...savedCustomModelPickerOption(model, customProviderName), source: "custom" });
    }
  }
  for (const option of nativeOptions) {
    if (!options.some((existing) => isSameModelRef(existing, option))) {
      options.push({ providerID: option.providerID, modelID: option.modelID,
        title: option.title, providerName: option.providerName, source: "native" });
    }
  }
  return options;
}

export function buildModelPickerCatalog(models, nativeOptions, autoModel, customProviderName) {
  const options = buildBaseModelCatalog(models, nativeOptions, customProviderName);
  const policy = modelPickerPolicy(models, autoModel.providerID);
  return withModelFeatureDescriptions(
    withoutDuplicateAutoTarget(options, policy.target, policy.hiddenModels, autoModel),
    policy.featureDescriptions,
  );
}

/** 手机获取桌面展示过滤前的完整目录；展示标记来自模型元数据，不取账号属性。 */
export function buildRemoteModelCatalog(models, nativeOptions, customProviderName) {
  const officialModels = models.filter((model) => model.builtin);
  const disabledModels = models.filter((model) => model.enabled === false)
    .map((model) => ({ providerID: model.id, modelID: model.modelId }));
  // 明确禁用的同一配置不能被残留原生目录重新启用。
  const options = buildBaseModelCatalog(models, nativeOptions, customProviderName)
    .filter((option) => option.source !== "native"
      || !disabledModels.some((model) => isSameModelRef(model, option)));
  return withModelFeatureDescriptions(options, modelFeatureDescriptions(models)).map((option) => {
    const model = option.source === "official" ? officialModels.find((model) =>
      model.id === option.providerID && model.modelId === option.modelID) : undefined;
    return {
      ...option,
      isVip: model?.isVipModel === true,
      isAuto: model?.isAuto === true,
      isFallback: model?.isFallback === true,
    };
  });
}
