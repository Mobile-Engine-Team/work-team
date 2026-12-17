import { useEffect, useState } from "react";
import type { RuntimeModel } from "@multica/core/types";
import { ChevronDown } from "lucide-react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  MODELS_GC_TIME_MS,
  resolveRuntimeModels,
  runtimeModelsKeys,
  staleTimeFor,
} from "@multica/core/runtimes/models";
import { Action, Input, Failure } from "./ui";
import { text, useTeam, useTeamQuery } from "./client";
import { ModelAuthPanel, useCodexModelAuth } from "./model-auth";
import { readModelCatalog } from "./model-catalog-api";
import { hostedModelName } from "./hosted-model-picker";
import { providerLabel } from "./configured-models";
export function ModelPicker({
  runtimeId,
  online,
  provider,
  local,
  value,
  onChange,
  onResolvedModel,
}: {
  runtimeId: string;
  online: boolean;
  provider?: string;
  local: boolean;
  value: string;
  onChange: (id: string) => void;
  onResolvedModel?: (model: RuntimeModel | undefined) => void;
}) {
  const { workspace } = useTeam();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [showAuth, setShowAuth] = useState(false);
  const localCodex = local && online && provider === "codex";
  const auth = useCodexModelAuth(localCodex);
  const needsAuth = localCodex && auth.data?.state === "running" && !auth.data.configured;
  const catalog = (force: boolean) =>
    resolveRuntimeModels(runtimeId, { force, workspaceSlug: workspace.slug });
  const key = runtimeModelsKeys.forRuntime(runtimeId);
  const catalogOptions = queryOptions({
    // Authorization changes must bypass both the old client data and the
    // server's runtime-wide cache. A manual refresh keeps the same query key.
    queryKey: localCodex
      ? [...key, "codex-auth", auth.data?.credentialVersion ?? (auth.data?.configured ? "configured" : "unconfigured")]
      : key,
    enabled: online && !!runtimeId && (!localCodex || !auth.isPending),
    queryFn: () => catalog(localCodex && !!auth.data),
    staleTime: (result) => staleTimeFor(result.state.data),
    gcTime: MODELS_GC_TIME_MS,
    retry: false,
  });
  const query = useQuery(catalogOptions);
  const teamCatalog = useTeamQuery(["model-catalog"], () => readModelCatalog(workspace.id));
  const supported = query.data?.supported !== false;
  const models = query.data?.models ?? [];
  const selectedModel = value ? models.find((model) => model.id === value) : models.find((model) => model.default);
  useEffect(() => { onResolvedModel?.(selectedModel); }, [onResolvedModel, selectedModel]);
  const needle = search.toLowerCase();
  const filtered = models.filter((model) =>
    `${model.id} ${model.label}`.toLowerCase().includes(needle),
  );
  const teamModels = (teamCatalog.data?.models ?? []).filter((m) => {
    const provider = teamCatalog.data?.providers.find((p) => p.id === m.providerId);
    if (!provider) return false;
    return `${provider.name} ${m.name} ${m.modelId}`.toLowerCase().includes(needle);
  });
  const select = (id: string) => {
    onChange(id);
    setOpen(false);
    setSearch("");
  };
  const triggerLabel =
    value.startsWith("team-model:")
      ? hostedModelName(teamCatalog.data, value)
      : models.find((model) => model.id === value)?.label ||
        value ||
        text("modelDefault");
  return (
    <div className="team-model-picker">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next && localCodex) void auth.refetch();
          if (!next) {
            setSearch("");
            setShowAuth(false);
          }
        }}
      >
        <PopoverTrigger
          className="team-model-trigger"
          aria-label={text("model")}
        >
          <span>{triggerLabel}</span>
          <ChevronDown size={16} />
        </PopoverTrigger>
        <PopoverContent className="team-model-popup" align="start">
          <div className="team-toolbar">
            <strong>{text("model")}</strong>
            <Action
              disabled={!catalogOptions.enabled || query.isFetching}
              onClick={() => {
                void client.fetchQuery({
                  ...catalogOptions,
                  queryFn: () => catalog(true),
                  staleTime: 0,
                }).catch(() => {
                  /* Query owns the error. */
                });
              }}
            >
              {text("refreshModels")}
            </Action>
            <Action onClick={() => setOpen(false)}>{text("close")}</Action>
          </div>
          {!online && <small>{text("modelsOffline")}</small>}
          {localCodex && auth.isError && (
            <small role="status">{text("modelAuthorizationUnavailable")}</small>
          )}
          {needsAuth && (
            <>
              <small role="status">{text("modelCatalogSignInHint")}</small>
              {!showAuth && (
                <div>
                  <Action onClick={() => setShowAuth(true)}>{text("modelSettings")}</Action>
                </div>
              )}
            </>
          )}
          {showAuth && localCodex && (
            auth.data?.configured
              ? <small role="status">{text("modelCatalogAuthorized")}</small>
              : <ModelAuthPanel />
          )}
          {provider === "codex" && query.data && !needsAuth && (
            <small>{text(query.data.cached ? "modelCatalogCached" : "modelCatalogEndpoint")}</small>
          )}
          {query.isFetching && (
            <small role="status">{text("discoveringModels")}</small>
          )}
          {query.data && query.isError
            ? <small role="alert">{text("modelCatalogRefreshFailed")}</small>
            : <Failure error={query.error} />}
          <Input
            autoFocus
            aria-label={text("searchModels")}
            placeholder={text("searchModels")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div
            className="team-model-options"
            role="group"
            aria-label="运行端默认模型"
          >
            <small className="team-model-group-label">可直接选用团队能力库真实模型（密钥不出云）或运行时发现模型</small>
            <button
              type="button"
              aria-pressed={!value}
              onClick={() => select("")}
            >
              {text("modelDefault")}
            </button>
          </div>
          {teamModels.length > 0 && (
            <div
              className="team-model-options"
              role="group"
              aria-label="团队能力库模型"
            >
              <small className="team-model-group-label">团队能力库模型</small>
              {teamModels.map((m) => {
                const p = teamCatalog.data?.providers.find((item) => item.id === m.providerId);
                const ready = m.enabled && !!p?.hasApiKey;
                const ref = `team-model:${m.id}`;
                return (
                  <button
                    type="button"
                    key={m.id}
                    disabled={!ready}
                    aria-pressed={value === ref}
                    onClick={() => select(ref)}
                  >
                    <strong>{providerLabel(teamCatalog.data?.providers ?? [], m.providerId)} · {m.name}</strong>
                    <small>{m.modelId}{!m.enabled ? " · 已停用" : !p?.hasApiKey ? " · 缺少密钥" : ""}</small>
                  </button>
                );
              })}
            </div>
          )}
          {!supported ? (
            <p>{text("modelManaged")}</p>
          ) : (
            <>
              <div
                className="team-model-options"
                role="group"
                aria-label="运行时模型"
              >
                <small className="team-model-group-label">运行时发现</small>
                {filtered.map((model) => (
                  <button
                    type="button"
                    key={model.id}
                    aria-pressed={value === model.id}
                    onClick={() => select(model.id)}
                  >
                    <strong>{model.label}</strong>
                    <small>{model.id}</small>
                  </button>
                ))}
                {!query.isFetching && !filtered.length && (
                  <small>{text("noModels")}</small>
                )}
              </div>
              {search.trim() &&
                !models.some((model) => model.id === search.trim()) &&
                (
                  <Action onClick={() => select(search.trim())}>
                    {text("useModelId")} · {search.trim()}
                  </Action>
                )}
              <small>{text("manualModelHint")}</small>
            </>
          )}
          {query.data?.unavailableModels?.map((model) => (
            <small key={model.id}>
              {model.label} · {model.reason}
            </small>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}
