export type PickerModelRef = { providerID: string; modelID: string };
export type PickerModelOption = PickerModelRef & {
  title: string;
  providerName: string;
  source?: string;
  featureDescription?: string;
};
export type RemoteModelOption = PickerModelOption & { isVip: boolean; isAuto: boolean; isFallback: boolean };
export type PickerModelConfiguration = {
  id: string;
  name: string;
  modelId: string;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  builtin?: boolean;
  officialRemote?: boolean;
  isVipModel?: boolean;
  isAuto?: boolean;
  isFallback?: boolean;
  hiddenFromPicker?: boolean;
  featureDesc?: string;
  auth?: { type: string; autoTargetModelId?: string; autoTargetProviderId?: string };
};
export declare function isSelectableSavedCustomModel(model: PickerModelConfiguration): boolean;
export declare function configuredModelIsEngineServed(model: Pick<PickerModelConfiguration, "auth" | "apiKey">): boolean;
export declare function configuredModelPickerOption(model: PickerModelConfiguration): PickerModelOption;
export declare function savedCustomModelPickerOption(model: PickerModelConfiguration, providerName: string): PickerModelOption;
export declare function modelPickerPolicy(models: readonly PickerModelConfiguration[], autoProviderID: string): {
  target: PickerModelRef | null;
  hiddenModels: PickerModelRef[];
  featureDescriptions: Map<string, string>;
};
export declare function isSameModelRef(left: PickerModelRef, right: PickerModelRef): boolean;
export declare function withoutDuplicateAutoTarget<T extends PickerModelRef>(options: readonly T[], target: PickerModelRef | null, hiddenModels: readonly PickerModelRef[], autoModel: PickerModelRef): T[];
export declare function withModelFeatureDescriptions<T extends PickerModelRef & { featureDescription?: string }>(options: readonly T[], descriptions: ReadonlyMap<string, string> | undefined): T[];
export declare function buildModelPickerCatalog(models: readonly PickerModelConfiguration[], nativeOptions: readonly PickerModelOption[], autoModel: PickerModelRef, customProviderName: string): PickerModelOption[];
export declare function buildRemoteModelCatalog(models: readonly PickerModelConfiguration[], nativeOptions: readonly PickerModelOption[], customProviderName: string): RemoteModelOption[];
