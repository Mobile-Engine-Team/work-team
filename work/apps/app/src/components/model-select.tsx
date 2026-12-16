"use client";

import * as React from "react";
import { Check, ChevronDown, CirclePlus, Layers, Loader2 } from "lucide-react";
import { isAutoModelRef } from "@openwork/mobilework-paths/constants";

import type { ModelOption, ModelRef } from "@/app/types";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import { COMPOSER_DROPDOWN_PANEL_CHROME } from "@/react-app/design-system/composer-icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { ModelFeatureTooltipContent } from "@/react-app/domains/shared/model-feature-tooltip-content";
import { useSettingsUiStore } from "@/react-app/domains/settings/mobilework/settings-ui-store";
import { useWorkspace } from "@/react-app/kernel/workspace-provider";
import { isDesktopProviderBlocked, NO_DESKTOP_RESTRICTIONS } from "@/app/lib/desktop-restrictions";
import { getConnectedProviderItems, useProviderListQuery } from "@/react-app/domains/connections/provider-list-query";
import {
  Command,
  CommandCollection,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  newProvidersEvent,
  workspaceModelsInvalidatedEvent,
  workspaceModelsInvalidationApplies,
  type WorkspaceModelsInvalidatedDetail,
} from "@/app/lib/provider-events";
import type { WorkspaceModelReadinessSnapshot } from "@/react-app/domains/connections/workspace-model-readiness";
import type { ModelConfig } from "@/react-app/domains/auth/mobilework-client";
import { useModelPickerCatalog } from "./use-model-picker-catalog";
import { ModelPickerCatalogStatus, ModelPickerPanel } from "./model-picker-panel";
import { filterAutoModelOptions } from "@/react-app/domains/session/new-task-model-selection";
import {
  listDisabledCustomProviderIds,
  modelPickerPolicy,
  withModelFeatureDescriptions,
  withModelRatios,
  withoutDuplicateAutoTarget,
} from "@/react-app/domains/shared/model-picker-options";
import {
  formatModelSeriesLabel,
  groupModelOptionsBySupplier,
  modelOptionKey,
} from "@/components/model-select-groups";

function savedModelToOption(model: ModelConfig): ModelOption {
  return {
    providerID: model.id,
    modelID: model.modelId,
    title: model.name,
    description: t("model_select.custom_models"),
    behaviorTitle: t("model_select.reasoning"),
    behaviorLabel: t("model_select.default_behavior"),
    behaviorDescription: "",
    behaviorValue: null,
    isFree: false,
    isConnected: true,
  };
}

function isSelectableCustomModel(model: ModelConfig) {
  return !model.builtin && model.enabled && model.id.trim().length > 0 && model.baseUrl.trim().length > 0 && model.modelId.trim().length > 0;
}

function useSavedCustomModelOptions(open: boolean, workspaceId?: string) {
  const { state, error, retry } = useModelPickerCatalog(open, workspaceId);
  const derived = React.useMemo(() => {
    const models = state?.models ?? [];
    return {
      options: models.filter(isSelectableCustomModel).map(savedModelToOption),
      disabledCustomProviderIds: listDisabledCustomProviderIds(models),
      enabledCatalogProviderIds: state ? new Set(models
        .filter((model) => model.enabled !== false && model.id.trim().length > 0 && (model.builtin || isSelectableCustomModel(model)))
        .map((model) => model.id)) : null,
      customModelEntryEnabled: state?.customModelEntryEnabled === true,
      pickerPolicy: state ? modelPickerPolicy(models) : null,
    };
  }, [state]);
  return { ...derived, error, retry };
}

function useModelOptions(
  open: boolean,
  readiness?: WorkspaceModelReadinessSnapshot,
  workspaceId?: string,
) {
  const { client, opencodeBaseUrl, selectedWorkspaceRoot } = useWorkspace();
  const checkDesktopRestriction = NO_DESKTOP_RESTRICTIONS;

  const { data, refetch } = useProviderListQuery({
    client,
    baseUrl: opencodeBaseUrl,
    directory: selectedWorkspaceRoot,
    enabled: Boolean(client) && !readiness,
  });

  React.useEffect(() => {
    if (!client) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceModelsInvalidatedDetail>).detail;
      if (workspaceId && !workspaceModelsInvalidationApplies(workspaceId, detail)) return;
      // 目录通知早于引擎重载。此刻 /provider 还是旧列表，等 engine-reload 再读。
      if (detail?.reason === "catalog") return;
      void refetch();
    };
    window.addEventListener(workspaceModelsInvalidatedEvent, handler);
    return () => window.removeEventListener(workspaceModelsInvalidatedEvent, handler);
  }, [client, refetch, workspaceId]);

  React.useEffect(() => {
    if (!client || readiness) return;
    const handler = () => {
      void refetch();
    };
    window.addEventListener(newProvidersEvent, handler);
    return () => window.removeEventListener(newProvidersEvent, handler);
  }, [client, readiness, refetch]);

  // Apply org-level restrictions (dev #1505) on top of the raw model list
  // so the picker never surfaces blocked options:
  //   - `allowZenModel` hides the built-in OpenCode provider entries when false
  //   - `allowCustomProviders` hides providers that OpenCode does not report
  //     as connected through the provider list endpoint.
  return React.useMemo(() => {
    const restrictToCloud = checkDesktopRestriction({
      restriction: "allowCustomProviders",
    });

    const options = readiness
      ? readiness.options.map((model) => ({
          providerID: model.providerID,
          modelID: model.modelID,
          title: MODEL_TITLE_OVERRIDES[model.providerID] ?? model.title,
          description: model.providerName,
          behaviorTitle: t("model_select.reasoning"),
          behaviorLabel: t("model_select.default_behavior"),
          behaviorDescription: "",
          behaviorValue: null,
          isFree: false,
          isConnected: true,
        }))
      : getConnectedProviderItems(data).flatMap((provider) =>
          Object.entries(provider.models ?? {}).map(([id, model]) => ({
            providerID: provider.id,
            modelID: id,
            title: MODEL_TITLE_OVERRIDES[provider.id] ?? model.name,
            description: provider.name,
            behaviorTitle: t("model_select.reasoning"),
            behaviorLabel: t("model_select.default_behavior"),
            behaviorDescription: "",
            behaviorValue: null,
            isFree: false,
            isConnected: true,
          })),
        );

    return options.filter((option) => {
      if (
        isDesktopProviderBlocked({
          providerId: option.providerID,
          checkRestriction: checkDesktopRestriction,
        })
      ) {
        return false;
      }

      if (restrictToCloud && !option.isConnected) {
        return false;
      }

      return true;
    });
  }, [checkDesktopRestriction, data, readiness]);
}

type ModelSelectModelItem = {
  kind: "model";
  id: string;
  option: ModelOption;
};

type ModelSelectGroup = {
  id: string;
  value: string;
  items: ModelSelectModelItem[];
  custom: boolean;
  /** Skip the group title — design 940:42223 second row is the Auto item, no「通用模型」header. */
  hideLabel: boolean;
  /** Render a divider below this group (hi-fi: 内置模型 group vs provider groups). */
  separatorAfter: boolean;
};

// MobileWork: pin the 九天 models to the top of the MoMA group (in this order),
// ahead of the remaining models which otherwise sort alphabetically and scatter
// them. Keyed by providerID (= ModelConfig id).
const MOMA_PINNED_PROVIDER_IDS = [
  "moma-jiutian-lan-35b",
  "moma-jiutian-lan-236b",
  "moma-dsv4",
];

// MobileWork: display-title overrides keyed by providerID. The model name comes
// from the provider list (store.mjs name split on " · "), but for a few models
// we want a specific picker label regardless of what's persisted in models.json.
const MODEL_TITLE_OVERRIDES: Record<string, string> = {};

function momaPinnedRank(providerID: string): number {
  const i = MOMA_PINNED_PROVIDER_IDS.indexOf(providerID.trim().toLowerCase());
  return i === -1 ? MOMA_PINNED_PROVIDER_IDS.length : i;
}

function modelCategoryGroups(
  modelOptions: ModelOption[],
  savedCustomKeys: ReadonlySet<string>,
): ModelSelectGroup[] {
  const toItem = (option: ModelOption): ModelSelectModelItem => ({
    kind: "model",
    id: modelOptionKey(option),
    option,
  });
  const sortItems = (items: ModelSelectModelItem[]) => items.sort((a, b) => {
    const rankDiff = momaPinnedRank(a.option.providerID) - momaPinnedRank(b.option.providerID);
    if (rankDiff !== 0) return rankDiff;
    return a.option.title.localeCompare(b.option.title);
  });
  const { supplierGroups, customModels } = groupModelOptionsBySupplier(
    modelOptions,
    savedCustomKeys,
  );
  const seriesGroups = supplierGroups.map((group) => ({
    id: group.id,
    value: formatModelSeriesLabel(t("model_select.model_series"), group.supplier),
    items: sortItems(group.models.map(toItem)),
    custom: false,
    hideLabel: false,
    // 底部分隔线由「配置自定义模型」footer 的 border-t 单独承担（MasterGo 940:42138 仅 1 条直线）。
    separatorAfter: false,
  }));

  const customGroups: ModelSelectGroup[] = customModels.length > 0 ? [
    {
      id: "custom-models",
      value: t("model_select.custom_models"),
      items: sortItems(customModels.map(toItem)),
      custom: true,
      hideLabel: false,
      separatorAfter: false,
    },
  ] : [];

  return [
    ...seriesGroups,
    ...customGroups,
  ];
}

// Hi-fi「内置模型」group icon for the 自动 option (light-blue cube).
function AutoModelIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="1.8 1.4 20.38 21.15" className={className} aria-hidden="true">
      <path d="M3.6248928285,7.69757080078125L3.5947265625,7.71265411378125L3.5947265625,16.264785800781247L11.9809436625,20.67659880078125L11.9809436625,11.86805440078125L3.6248928285,7.69757080078125Z" fill="#FFFFFF" />
      <path d="M20.352186,7.70511488515625L11.9810505,3.30084228515625L3.9492873,7.52411748515625L3.625,7.69757318515625L11.9810505,11.86805728515625L12.079092,11.82280828515625L20.374809,7.72019768515625L20.374809,7.71265648515625L20.352186,7.70511488515625Z" fill="#91D5FF" />
      <path d="M22.02725025,6.898125163671875C21.89947525,6.631978063671875,21.69098425,6.412929963671875,21.43146725,6.272175763671875L12.62292225,1.611490133671875C12.22149925,1.400946914671875,11.74228005,1.400946914671875,11.34085655,1.611490133671875L2.53985423,6.242009163671875C2.4007623799999998,6.327580463671875,2.27815452,6.437417063671875,2.17785922,6.566295663671875C2.09062502,6.654649763671875,2.01463448,6.753437563671875,1.9516124,6.860416863671875C1.856826898,7.047706563671875,1.805283248,7.253881463671875,1.80078125,7.463741263671875L1.80078125,16.513616763671877C1.8055781121,17.029369763671873,2.0960343200000002,17.499908763671876,2.5549373600000003,17.735349763671874L11.35593985,22.365867763671876C11.54726695,22.475026763671874,11.76183125,22.537070763671874,11.98188925,22.546865763671875L12.08747225,22.546865763671875C12.27408625,22.537542763671876,12.45659325,22.488700763671876,12.62292225,22.403575763671874L21.42392525,17.773055763671874C21.88282825,17.537616763671874,22.17328425,17.067077763671875,22.17808125,16.551323763671874L22.17808125,7.463742263671875C22.17052225,7.266327363671875,22.11899225,7.073089563671875,22.02725025,6.898125163671875Z M20.37564825,7.720155763671875L12.07993025,11.822766763671876L11.98188925,11.875556763671876L11.98188925,20.676559763671875L3.5881313500000003,16.264746763671873L3.5881313500000003,7.712614063671875L3.91241865,7.539157863671875L11.98188925,3.300800363671875L20.35302325,7.705072363671875L20.37564825,7.720155763671875Z" fill="#40A9FF" />
    </svg>
  );
}

/** Auto row only — no「智能推荐」/「通用模型」title (MasterGo 940:42223 second row). */
function autoModelGroup(modelOptions: ModelOption[]): ModelSelectGroup | null {
  const target = modelOptions.find((option) => isAutoModelRef(option));
  if (!target) return null;
  return {
    id: "auto-model",
    value: "",
    custom: false,
    hideLabel: true,
    separatorAfter: false,
    items: [{
      kind: "model",
      id: "auto-model",
      option: {
        ...target,
        title: t("model_select.auto"),
      },
    }],
  };
}

function isSameModel(a: ModelRef, b: ModelRef) {
  return a.providerID === b.providerID && a.modelID === b.modelID;
}

/** 模型下拉：宽 310，高度随内容，最高 450，超出滚动。 */
const MODEL_SELECT_PANEL_FRAME =
  "flex w-[310px] max-h-[450px] min-h-0 flex-col overflow-hidden";

interface ModelSelectProps {
  open: boolean;
  value: ModelRef;
  onOpenChange: (open: boolean) => void;
  onChange: (model: ModelRef) => void;
  disabled?: boolean;
  triggerIconSrc?: string;
  triggerClassName?: string;
  /** Icon-only trigger when the composer toolbar is compact. */
  compact?: boolean;
  /** Status appended to the compact trigger's tooltip and accessible name. */
  triggerStatusLabel?: string;
  readiness?: WorkspaceModelReadinessSnapshot;
  onReadinessRetry?: () => void;
  onReadinessResolve?: () => void;
  readinessResolveLabel?: string;
  onConfigureModels?: () => void;
  allowAuto?: boolean;
  /** 嵌入会话框工具栏浮层：只渲染列表，不渲染工具栏触发器。 */
  panelOnly?: boolean;
  /** 常驻的嵌入面板定位与外框；数据齐全且打开时才展示。 */
  panelClassName?: string;
  /** 仅用于常驻预读的输入框；其他入口在面板内展示加载反馈。 */
  deferPanelUntilReady?: boolean;
  /** Active workspace whose OpenCode instance must reload projected providers. */
  workspaceId?: string;
}

export function ModelSelect({
  open,
  value,
  onOpenChange,
  onChange,
  disabled = false,
  triggerIconSrc,
  triggerClassName,
  compact = false,
  triggerStatusLabel,
  readiness,
  onReadinessRetry,
  onReadinessResolve,
  readinessResolveLabel,
  onConfigureModels,
  allowAuto = false,
  panelOnly = false,
  panelClassName,
  deferPanelUntilReady = false,
  workspaceId,
}: ModelSelectProps) {
  const runtimeModelOptions = useModelOptions(open, readiness, workspaceId);
  const {
    options: savedCustomModelOptions,
    disabledCustomProviderIds,
    enabledCatalogProviderIds,
    customModelEntryEnabled,
    pickerPolicy,
    error: catalogError,
    retry: retryCatalog,
  } = useSavedCustomModelOptions(open, workspaceId);
  const openSettings = useSettingsUiStore((state) => state.openSettings);
  const catalogPending = !pickerPolicy && !catalogError;
  const savedCustomKeys = React.useMemo(
    () => new Set(savedCustomModelOptions.map(modelOptionKey)),
    [savedCustomModelOptions],
  );
  const modelOptions = React.useMemo(() => {
    if (!pickerPolicy) return [];
    // 设置页关掉自定义模型后：savedCustom 已不含该项，但 /provider 可能仍投影同一
    // providerId，会落到「某某系列」分组——按本地 disabled 再滤一层（与自动化弹窗对齐）。
    const runtimeVisible = runtimeModelOptions.filter((option) => {
      if (disabledCustomProviderIds.has(option.providerID)) return false;
      // 目录还没回来时先沿用引擎列表；回来后，已下架、不在目录里的模型不再出现。
      if (enabledCatalogProviderIds && !enabledCatalogProviderIds.has(option.providerID)) return false;
      return true;
    });
    const seen = new Set(runtimeVisible.map(modelOptionKey));
    const visibleOptions = withoutDuplicateAutoTarget(filterAutoModelOptions(
      [
        ...runtimeVisible,
        ...savedCustomModelOptions.filter((option) => !seen.has(modelOptionKey(option))),
      ],
      allowAuto,
    ), pickerPolicy.target, pickerPolicy.hiddenModels);
    return withModelRatios(
      withModelFeatureDescriptions(visibleOptions, pickerPolicy.featureDescriptions),
      pickerPolicy.modelRatios,
    );
  }, [allowAuto, disabledCustomProviderIds, enabledCatalogProviderIds, runtimeModelOptions, savedCustomModelOptions, pickerPolicy]);

  const selectedOption = modelOptions?.find((option) =>
    isSameModel(value, {
      providerID: option.providerID,
      modelID: option.modelID,
    }),
  );

  const groups = React.useMemo(() => {
    const categoryGroups = modelCategoryGroups(modelOptions, savedCustomKeys);
    const autoGroup = autoModelGroup(modelOptions);
    return autoGroup ? [autoGroup, ...categoryGroups] : categoryGroups;
  }, [modelOptions, savedCustomKeys]);

  const handleSelect = (option: ModelOption) => {
    onChange({ providerID: option.providerID, modelID: option.modelID });
    onOpenChange(false);
  };

  const handleConfigureModels = React.useCallback(() => {
    onOpenChange(false);
    onConfigureModels?.();
    openSettings("models");
  }, [onConfigureModels, onOpenChange, openSettings]);

  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    if (readiness?.status !== "retrying" || !readiness.nextRetryAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [readiness?.nextRetryAt, readiness?.status]);
  const retrySeconds = readiness?.nextRetryAt
    ? Math.max(0, Math.ceil((readiness.nextRetryAt - now) / 1_000))
    : 0;
  const readinessLabel = (() => {
    if (!readiness || readiness.status === "ready") return null;
    if (readiness.status === "loading") return t("model_readiness.loading");
    if (readiness.status === "retrying") {
      // nextRetryAt 为 null 表示该次 attempt 正在执行(协调器快照语义),不是
      // 「0 秒后重试」——分开呈现,避免误导。
      const key = readiness.nextRetryAt
        ? t("model_readiness.retrying")
        : t("model_readiness.attempting");
      return key
        .replace("{attempt}", String(Math.min(readiness.attempt, readiness.maxRetries)))
        .replace("{max}", String(readiness.maxRetries))
        .replace("{seconds}", String(retrySeconds));
    }
    if (readiness.status === "auth-required") {
      return readiness.failureReason === "worker-auth"
        ? t("model_readiness.worker_auth_required")
        : t("model_readiness.auth_required");
    }
    if (readiness.status === "empty") return t("model_readiness.empty");
    return t("model_readiness.unreachable");
  })();
  const autoSelected = allowAuto && isAutoModelRef(value);
  const customSelected = savedCustomKeys.has(modelOptionKey(value));
  const selectedLabel = autoSelected
    ? t("model_select.auto")
    : readinessLabel ?? selectedOption?.title ?? value.modelID ?? t("model_select.select_model");
  const compactTriggerLabel = triggerStatusLabel
    ? `模型：${selectedLabel}，${triggerStatusLabel}`
    : `模型：${selectedLabel}`;

  const panel = (
    <div className={MODEL_SELECT_PANEL_FRAME}>
      <ModelPickerCatalogStatus pending={catalogPending} error={catalogError} onRetry={retryCatalog} />
      <div className="min-h-0 flex-1 overflow-y-auto [&_[data-slot=scroll-area]]:h-auto [&_[data-slot=scroll-area]]:max-h-none">
        <Command items={groups} autoHighlight={false} keepHighlight={false}>
          <CommandEmpty>
            {readinessLabel ? (
              <div className="flex flex-col items-center gap-2 px-4 py-6 text-center text-xs text-muted-foreground" aria-live="polite">
                {readiness?.status === "loading" || readiness?.status === "retrying" ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : null}
                <span>{readinessLabel}</span>
                <div className="flex items-center gap-2">
                  {readiness?.status === "retrying" ||
                  readiness?.status === "unreachable" ||
                  readiness?.status === "empty" ||
                  readiness?.status === "auth-required" ? (
                    <button
                      type="button"
                      className="rounded-md border border-border px-2 py-1 text-foreground hover:bg-accent"
                      onClick={onReadinessRetry}
                    >
                      {t("model_readiness.retry_now")}
                    </button>
                  ) : null}
                  {(readiness?.status === "empty" || readiness?.status === "auth-required") && onReadinessResolve ? (
                    <button
                      type="button"
                      className="rounded-md border border-border px-2 py-1 text-foreground hover:bg-accent"
                      onClick={onReadinessResolve}
                    >
                      {readinessResolveLabel ?? t("model_readiness.open_settings")}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              pickerPolicy ? t("model_select.no_models") : null
            )}
          </CommandEmpty>
          <CommandList>
            {(group: ModelSelectGroup) => {
              return (
              <CommandGroup
                key={group.id}
                items={group.items}
                className={group.separatorAfter ? "mb-1 border-b border-[color:var(--mw-divider)] pb-1 dark:border-[color:var(--mw-dropdown-separator)]" : undefined}
              >
                {group.hideLabel ? null : (
                <CommandGroupLabel className="p-0">
                  <span className="block px-2 py-1.5 text-sm text-[color:var(--mw-gray-2)]">
                    {group.value}
                  </span>
                </CommandGroupLabel>
                )}
                <CommandCollection>
                  {(item: ModelSelectModelItem) => {
                    const option = item.option;
                    const isAutoItem = isAutoModelRef(option);
                    const checked = isSameModel(value, option);
                    return (
                      <Tooltip key={item.id} disabled={!option.featureDescription}>
                        <TooltipTrigger
                          render={
                            <CommandItem
                              className={cn(
                                // hover / 键盘高亮：浅色 --mw-divider；深色下拉行 --mw-dropdown-row-hover。选中仍是品牌底。
                                "cursor-pointer gap-2.5 rounded-[3px] transition-colors",
                                checked
                                  ? "bg-[color:var(--mw-brand-bg)] text-[color:var(--mw-dropdown-text-selected)] data-highlighted:bg-[color:var(--mw-brand-bg)] dark:bg-[var(--mw-dropdown-row-selected)] dark:data-highlighted:bg-[var(--mw-dropdown-row-selected)]"
                                  : "hover:bg-[color:var(--mw-divider)] data-highlighted:bg-[color:var(--mw-divider)] dark:hover:bg-[var(--mw-dropdown-row-hover)] dark:data-highlighted:bg-[var(--mw-dropdown-row-hover)]",
                              )}
                              value={`${modelOptionKey(option)} ${option.title} ${option.description ?? ""} ${option.featureDescription ?? ""}`}
                              onClick={() => handleSelect(option)}
                              data-checked={checked}
                            />
                          }
                        >
                        {isAutoItem ? (
                          <AutoModelIcon className="size-6 shrink-0" />
                        ) : (
                          <ProviderIcon
                            providerId={option.providerID}
                            providerName={option.description}
                            className="size-6 shrink-0"
                            size={24}
                          />
                        )}
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="min-w-0 truncate text-sm">
                            {option.title}
                          </span>
                          {isAutoItem ? (
                            <span className="shrink-0 rounded-[4px] bg-[color:var(--mw-brand-bg)] px-1 py-px text-xs leading-5 text-[color:var(--mw-brand)] dark:bg-[var(--mw-new-task-bg)] dark:text-[color:var(--mw-brand)]">
                              {t("model_select.default_behavior")}
                            </span>
                          ) : null}
                        </span>
                        {/* 云端倍率（积分消耗统计）：行尾灰字 `0.31x`（MasterGo 1490:38554）。
                            缺失（云端未配置/自定义模型）不占位；auto 显示目标模型的倍率。 */}
                        {typeof option.modelRatio === "number" && option.modelRatio > 0 ? (
                          <span className="shrink-0 text-xs leading-5 text-[color:var(--mw-gray-3)]">
                            {`${option.modelRatio.toFixed(2)}x`}
                          </span>
                        ) : null}
                        {checked ? (
                          <Check className="size-4 shrink-0 text-[color:var(--mw-success-normal)]" />
                        ) : null}
                        </TooltipTrigger>
                        {option.featureDescription ? (
                          <ModelFeatureTooltipContent>
                            {option.featureDescription}
                          </ModelFeatureTooltipContent>
                        ) : null}
                      </Tooltip>
                    );
                  }}
                </CommandCollection>
              </CommandGroup>
              );
            }}
          </CommandList>
        </Command>
      </div>
      {/* MasterGo 912:35441：分隔线 +「配置自定义模型」；入口受 customModelEntryEnabled 门禁（环境变量可关）。 */}
      {customModelEntryEnabled ? (
        <div className="shrink-0 px-5 pb-2.5">
          <div className="h-px bg-[var(--mw-gray-8)] dark:bg-[color:var(--mw-dropdown-separator)]" />
          <button
            type="button"
            className="mt-3 flex items-center gap-1.5 text-[14px] leading-6 text-[color:var(--mw-brand)] transition-colors hover:opacity-80 dark:text-dls-accent"
            onClick={handleConfigureModels}
          >
            <CirclePlus className="size-4 shrink-0" />
            {t("model_select.configure_custom_model")}
          </button>
        </div>
      ) : null}
    </div>
  );

  if (panelOnly) {
    return (
      <ModelPickerPanel open={open} pending={catalogPending} deferUntilReady={deferPanelUntilReady} className={panelClassName}>
        {panel}
      </ModelPickerPanel>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);
      }}
    >
      <PopoverTrigger
        type="button"
        disabled={disabled}
        aria-label={compact ? compactTriggerLabel : t("model_select.change_model")}
        title={compact ? (triggerStatusLabel ? compactTriggerLabel : undefined) : selectedLabel}
        aria-keyshortcuts="Meta+Alt+/"
        className={cn(
          triggerClassName ??
            "flex items-center gap-1.5 rounded-full border border-gray-6 bg-[var(--mw-surface)] px-2.5 py-1 text-sm text-[color:var(--mw-brand)] transition-[color,background-color,border-color] hover:border-[color:var(--mw-brand)] hover:bg-[color:var(--mw-brand-surface)] disabled:pointer-events-none disabled:opacity-60",
          !compact && "min-w-0 max-w-[11rem] shrink",
          compact && triggerStatusLabel && "relative",
        )}
      >
        {autoSelected ? (
          <AutoModelIcon className={cn("shrink-0", compact ? "size-[14px]" : "size-4")} />
        ) : value.providerID ? (
          <ProviderIcon
            providerId={value.providerID}
            fallbackText={customSelected ? value.modelID : undefined}
            className={cn("shrink-0", compact ? "size-[14px]" : "size-4")}
            size={compact ? 14 : 16}
          />
        ) : triggerIconSrc ? (
          <img
            src={triggerIconSrc}
            alt=""
            decoding="async"
            draggable={false}
            className={`shrink-0 object-contain ${compact ? "size-[14px]" : "size-4"}`}
          />
        ) : (
          <Layers className={cn("shrink-0", compact ? "size-[14px]" : "size-4")} />
        )}
        {compact && triggerStatusLabel ? (
          <span
            aria-hidden="true"
            className="absolute right-0 top-0 size-2 rounded-full border border-[color:var(--mw-surface)] bg-[color:var(--mw-error)]"
          />
        ) : null}
        {compact ? null : (
          <>
            <span className="min-w-0 flex-1 truncate">{selectedLabel}</span>
            <ChevronDown className="size-4 shrink-0" />
          </>
        )}
      </PopoverTrigger>
      <PopoverContent
        className={`w-[310px] max-h-[450px] gap-0 overflow-hidden rounded-[8px] bg-[var(--mw-dropdown-surface)] p-px ring-0 ${COMPOSER_DROPDOWN_PANEL_CHROME} **:data-[slot=scroll-area-viewport]:data-has-overflow-y:pe-0.5`}
        align="start"
        initialFocus={false}
      >
        {panel}
      </PopoverContent>
    </Popover>
  );
}
