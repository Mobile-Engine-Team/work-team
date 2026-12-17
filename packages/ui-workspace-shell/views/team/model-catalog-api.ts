import { z } from "zod";
import { request } from "../workbench/api";
import type { ModelCatalog, ModelProviderKind } from "./configured-models";

const ProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["openai", "anthropic", "dashscope", "custom"]),
  base_url: z.string(),
  api_key_hint: z.string(),
  has_api_key: z.boolean(),
});

const ModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider_id: z.string(),
  model_id: z.string(),
  enabled: z.boolean(),
  bound: z.number().optional(),
});

const CatalogSchema = z.object({
  providers: z.array(ProviderSchema),
  models: z.array(ModelSchema),
});

const StatusSchema = z.object({ status: z.string() });
const PruneSchema = z.object({ deleted: z.number() });

export function toConfiguredCatalog(
  data: z.infer<typeof CatalogSchema>,
): ModelCatalog {
  return {
    providers: data.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      kind: provider.kind,
      baseUrl: provider.base_url,
      apiKey: "",
      apiKeyHint: provider.api_key_hint,
      hasApiKey: provider.has_api_key,
    })),
    models: data.models.map((model) => ({
      id: model.id,
      name: model.name,
      providerId: model.provider_id,
      modelId: model.model_id,
      enabled: model.enabled,
      ...(model.bound ? {bound:model.bound} : {}),
    })),
  };
}

export function readModelCatalog(workspaceId: string) {
  return request(workspaceId, "/model-catalog", CatalogSchema).then(
    toConfiguredCatalog,
  );
}

export function createModelProvider(
  workspaceId: string,
  input: {
    name: string;
    kind: ModelProviderKind;
    baseUrl: string;
    apiKey: string;
  },
) {
  return request(workspaceId, "/model-providers", ProviderSchema, {
    name: input.name,
    kind: input.kind,
    base_url: input.baseUrl,
    api_key: input.apiKey,
  });
}

export function deleteModelProvider(workspaceId: string, id: string) {
  return request(
    workspaceId,
    `/model-providers/${id}`,
    StatusSchema,
    undefined,
    "DELETE",
  );
}

export function createModelEntry(
  workspaceId: string,
  input: {
    name: string;
    providerId: string;
    modelId: string;
    enabled?: boolean;
  },
) {
  return request(workspaceId, "/models", ModelSchema, {
    name: input.name,
    provider_id: input.providerId,
    model_id: input.modelId,
    enabled: input.enabled ?? true,
  });
}

export function patchModelEntry(
  workspaceId: string,
  id: string,
  patch: { name?: string; modelId?: string; enabled?: boolean },
) {
  return request(
    workspaceId,
    `/models/${id}`,
    ModelSchema,
    {
      name: patch.name,
      model_id: patch.modelId,
      enabled: patch.enabled,
    },
    "PATCH",
  );
}

export function deleteModelEntry(workspaceId: string, id: string) {
  return request(
    workspaceId,
    `/models/${id}`,
    StatusSchema,
    undefined,
    "DELETE",
  );
}

export function pruneStaleRuntimes(workspaceId: string) {
  return request(workspaceId, "/runtimes/prune-stale", PruneSchema, {});
}

export function updateModelProvider(workspaceId: string, id: string, input: {
  name: string; kind: ModelProviderKind; baseUrl: string; apiKey: string;
}) {
  return request(workspaceId, `/model-providers/${id}`, ProviderSchema, {
    name: input.name, kind: input.kind, base_url: input.baseUrl, api_key: input.apiKey,
  }, "PUT");
}

export function checkCatalogModel(workspaceId:string, id:string) {
  return request(workspaceId, `/models/${id}/check`, StatusSchema, {});
}

export function importModelEntries(
  workspaceId: string,
  providerId: string,
  entries: {modelId:string; name:string}[],
  enabled: boolean,
) {
  return request(workspaceId, "/models", z.object({added:z.number(), skipped:z.number()}), {
    provider_id: providerId, enabled,
    models: entries.map(({modelId,name})=>({model_id:modelId,name})),
  });
}
