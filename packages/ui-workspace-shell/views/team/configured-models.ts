export type ModelProviderKind = "openai" | "anthropic" | "dashscope" | "custom";

export type ConfiguredProvider = {
  id: string;
  name: string;
  kind: ModelProviderKind;
  baseUrl: string;
  /** Write-only; list APIs never return the raw key. */
  apiKey: string;
  apiKeyHint?: string;
  hasApiKey?: boolean;
};

export type ConfiguredModel = {
  id: string;
  name: string;
  providerId: string;
  modelId: string;
  enabled: boolean;
  bound?: number;
};

export type ModelCatalog = {
  providers: ConfiguredProvider[];
  models: ConfiguredModel[];
};

export const emptyModelCatalog: ModelCatalog = { providers: [], models: [] };

export function providerLabel(
  providers: ConfiguredProvider[],
  providerId: string,
) {
  return providers.find((p) => p.id === providerId)?.name || "未知供应商";
}

export function enabledConfiguredModels(catalog: ModelCatalog) {
  return catalog.models.filter((model) => model.enabled);
}

export function apiKeyHint(provider: {
  apiKey?: string;
  apiKeyHint?: string;
  hasApiKey?: boolean;
}) {
  if (provider.apiKeyHint) return provider.apiKeyHint;
  const value = provider.apiKey?.trim() || "";
  if (!value) return provider.hasApiKey ? "已配置" : "未填写";
  if (value.length <= 8) return "••••••••";
  return `${value.slice(0, 3)}······${value.slice(-4)}`;
}

export function newCatalogId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Keep legacy `models: string[]` in sync with catalog display names. */
export function catalogDisplayNames(catalog: ModelCatalog) {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const model of catalog.models) {
    const key = model.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(model.name);
  }
  return names;
}

export const providerKindOptions: { value: ModelProviderKind; label: string }[] =
  [
    { value: "openai", label: "OpenAI 兼容" },
    { value: "anthropic", label: "Anthropic" },
    { value: "dashscope", label: "通义千问" },
    { value: "custom", label: "自定义" },
  ];
