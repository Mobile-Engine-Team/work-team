/** @jsxImportSource react */
import { DEFAULT_MAF_ENABLED, resolveMafEnabled } from "@openwork/maf-shield/model-policy";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react";

import { MwBadge, MwButton, MwInput, MwPageTitle, MwSelect, MwSwitch, MW_DARK_BRAND_BUTTON } from "../kit";
import { MwConfirmDialog } from "../components/mw-confirm-dialog";
import { MwHelpTip } from "../components/mw-help-tip";
import {
  CUSTOM_PROVIDER_VALUE,
  getModelProviderGroups,
  findProviderPresetByBaseUrl,
  findProviderPresetByLabel,
} from "../content/model-providers";
import {
  listModelsWithState,
  saveModels,
  setOfficialMaf,
  type ModelAuth,
  type ModelAuthType,
  type ModelConfig,
} from "@/react-app/domains/auth/mobilework-client";
import {
  mergeUserModels,
  parseModelsJson,
  toModelsJsonText,
} from "../lib/models-json";
import {
  reloadActiveWorkspaceEngine,
  resolveActiveWorkspaceRoot,
  useActiveWorkspaceRoot,
} from "@/react-app/domains/shared/use-workspace-root";
import { useAccountId } from "@/react-app/domains/auth/auth-provider";
import { describeSessionError } from "@/react-app/domains/session/errors/session-error-classifier";
import { dispatchWorkspaceModelsInvalidated } from "@/app/lib/provider-events";
import { invalidateMafRuntimeCache } from "@/react-app/domains/session/maf/maf-runtime";
import { invalidateUserModelProviderIdsCache } from "@/react-app/domains/session/status/token-quota-scope";
import {
  formatMobileWorkErrorTitle,
  resolveMobileWorkBoundaryError,
  type MobileWorkError,
} from "@/react-app/domains/shared/errors/mobilework-error";
import { MobileWorkErrorDisplay } from "@/react-app/domains/shared/errors/mobilework-error-display";
import { toast } from "@/components/ui/sonner";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DEFAULT_ASR_WS_URL,
  readAsrConfig,
  writeAsrContinuousDefault,
  writeAsrWsUrl,
} from "@/react-app/domains/session/voice/asr/asr-config";
import {
  DEFAULT_SEEDANCE_BASE_URL,
  readSeedanceConfig,
  writeSeedanceBaseUrl,
} from "@/react-app/domains/session/seedance/seedance-config";
import { seedanceDiscover } from "@/react-app/domains/session/seedance/seedance-client";
import { MODEL_PREF_KEY } from "@/app/constants";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/**
 * 模型 — 改版后仅保留「本地配置文件 / 已保存模型」(PRD §3.4)。移除供应商连接区(R5)。
 * 已保存模型持久化到 ~/.mobilework/models.json，工作空间激活时注册为 OpenAI 兼容 provider。
 * 底部承载 R3 下沉来的 ASR / Seedance 服务地址配置。
 */

// --- Per-provider auth (Bearer / 磐智 / 聚智) -------------------------------

type AuthDraft = {
  authType: ModelAuthType;
  bearerToken: string;
  appId: string;
  appKey: string;
  jApiKey: string;
  jApiSecret: string;
  jModelId: string;
  jModelSource: string;
};

const authTypeOptions = (): Array<{ value: ModelAuthType; label: string }> => [
  { value: "bearer", label: t("mw_settings.models.auth_bearer") },
  { value: "panzhi", label: t("mw_settings.models.auth_panzhi") },
  { value: "juzhi", label: t("mw_settings.models.auth_juzhi") },
];

const emptyAuthDraft = (): AuthDraft => ({
  authType: "bearer",
  bearerToken: "",
  appId: "",
  appKey: "",
  jApiKey: "",
  jApiSecret: "",
  jModelId: "",
  jModelSource: "private",
});

const authDraftFromConfig = (m: ModelConfig): AuthDraft => {
  const a: ModelAuth = m.auth ?? { type: "bearer" };
  return {
    authType: a.type,
    bearerToken: a.type === "bearer" ? m.apiKey : "",
    appId: a.type === "panzhi" ? a.appId : "",
    appKey: a.type === "panzhi" ? a.appKey : "",
    jApiKey: a.type === "juzhi" ? a.apiKey : "",
    jApiSecret: a.type === "juzhi" ? a.apiSecret : "",
    jModelId: a.type === "juzhi" ? a.modelId : "",
    jModelSource: a.type === "juzhi" ? a.modelSource : "private",
  };
};

const buildAuth = (d: AuthDraft): { auth: ModelAuth; apiKey: string } => {
  if (d.authType === "panzhi") {
    return { auth: { type: "panzhi", appId: d.appId.trim(), appKey: d.appKey.trim() }, apiKey: "" };
  }
  if (d.authType === "juzhi") {
    return {
      auth: {
        type: "juzhi",
        apiKey: d.jApiKey.trim(),
        apiSecret: d.jApiSecret.trim(),
        modelId: d.jModelId.trim(),
        modelSource: d.jModelSource.trim() || "private",
      },
      apiKey: "",
    };
  }
  return { auth: { type: "bearer" }, apiKey: d.bearerToken.trim() };
};

const authCredsOk = (d: AuthDraft): boolean => {
  if (d.authType === "panzhi") return d.appId.trim().length > 0 && d.appKey.trim().length > 0;
  if (d.authType === "juzhi") {
    return d.jApiKey.trim().length > 0 && d.jApiSecret.trim().length > 0 && d.jModelId.trim().length > 0;
  }
  return d.bearerToken.trim().length > 0;
};

const modelCredsOk = (m: ModelConfig): boolean => {
  const a: ModelAuth = m.auth ?? { type: "bearer" };
  if (a.type === "panzhi") return !!(a.appId && a.appKey);
  if (a.type === "juzhi") return !!(a.apiKey && a.apiSecret && a.modelId);
  if (a.type === "gateway") return !!(a.appId && a.appKey);
  return m.apiKey.trim().length > 0;
};

function tokenLimitDraftValid(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (!/^\d+$/.test(trimmed)) return false;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0;
}

function parseTokenLimitDraft(value: string): number | undefined {
  return value.trim() ? Number(value.trim()) : undefined;
}

/** 非 bearer 鉴权在模型卡片上展示的签名徽标文案。 */
const signatureLabelKey = (type: ModelAuthType): string => {
  if (type === "panzhi") return "mw_settings.models.panzhi_signature";
  if (type === "gateway") return "mw_settings.models.gateway_signature";
  return "mw_settings.models.juzhi_signature";
};

function Field(props: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">{props.label}</span>
      {props.children}
    </div>
  );
}

/** 设计稿:输入/输出各一列,输入框(可手动输自定义值)+ 下方快捷按钮 chips(样式照设计稿)。 */
const INPUT_TOKEN_PRESETS = [32_768, 65_536, 131_072, 262_144];
const OUTPUT_TOKEN_PRESETS = [8_192, 16_384, 32_768, 65_536];

function TokenLimitField(props: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  presets: number[];
}) {
  const valid = tokenLimitDraftValid(props.value);
  const presetOptions = props.presets.map((v) => ({ value: String(v), label: `${Math.round(v / 1024)}K` }));
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">{props.label}</span>
      <MwInput
        aria-label={props.label}
        type="number"
        value={props.value}
        onChange={props.onChange}
        placeholder={t("mw_settings.models.provider_default")}
        className={cn("h-[34px]", !valid && "border-[var(--mw-danger)]")}
      />
      <div className="flex gap-2">
        {presetOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => props.onChange(option.value)}
            className={cn(
              "inline-flex h-[26px] min-w-[52px] items-center justify-center rounded-[4px] border text-[12px] leading-5 transition-colors",
              props.value === option.value
                ? "border-[var(--mw-brand)] bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]"
                : "border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)] dark:border-[var(--mw-settings-nav-active)] dark:bg-[var(--mw-settings-nav-surface)] dark:text-[var(--mw-welcome-subtitle)] dark:hover:bg-[var(--mw-settings-nav-active)]",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      {!valid ? (
        <span className="text-[12px] leading-4 text-[var(--mw-danger)]">
          {t("mw_settings.models.token_limit_invalid")}
        </span>
      ) : null}
    </div>
  );
}

function AuthFields(props: { draft: AuthDraft; onChange: (next: AuthDraft) => void }) {
  const { draft, onChange } = props;
  const set = (patch: Partial<AuthDraft>) => onChange({ ...draft, ...patch });
  return (
    <>
      <Field label={t("mw_settings.models.auth_type")}>
        <MwSelect
          aria-label={t("mw_settings.models.auth_type")}
          value={draft.authType}
          onChange={(v) => set({ authType: v as ModelAuthType })}
          options={authTypeOptions()}
          className="h-[34px]"
        />
      </Field>
      {draft.authType === "bearer" ? (
        <Field label={t("mw_settings.models.bearer_token_label")}>
          <MwInput
            aria-label={t("mw_settings.models.bearer_token_aria")}
            type="password"
            value={draft.bearerToken}
            onChange={(v) => set({ bearerToken: v })}
            placeholder={t("mw_settings.models.enter_bearer_token")}
            className="h-[34px]"
          />
        </Field>
      ) : null}
      {draft.authType === "panzhi" ? (
        <>
          <Field label={t("mw_settings.models.app_id")}>
            <MwInput aria-label={t("mw_settings.models.app_id")} value={draft.appId} onChange={(v) => set({ appId: v })} placeholder={t("mw_settings.models.enter_app_id")} className="h-[34px]" />
          </Field>
          <Field label={t("mw_settings.models.app_key")}>
            <MwInput aria-label={t("mw_settings.models.app_key")} type="password" value={draft.appKey} onChange={(v) => set({ appKey: v })} placeholder={t("mw_settings.models.enter_app_key")} className="h-[34px]" />
          </Field>
        </>
      ) : null}
      {draft.authType === "juzhi" ? (
        <>
          <Field label={t("mw_settings.models.api_key")}>
            <MwInput aria-label={t("mw_settings.models.api_key")} value={draft.jApiKey} onChange={(v) => set({ jApiKey: v })} placeholder={t("mw_settings.models.enter_api_key")} className="h-[34px]" />
          </Field>
          <Field label={t("mw_settings.models.api_secret")}>
            <MwInput aria-label={t("mw_settings.models.api_secret")} type="password" value={draft.jApiSecret} onChange={(v) => set({ jApiSecret: v })} placeholder={t("mw_settings.models.enter_api_secret")} className="h-[34px]" />
          </Field>
          <Field label={t("mw_settings.models.auth_model_id")}>
            <MwInput aria-label={t("mw_settings.models.model_id")} value={draft.jModelId} onChange={(v) => set({ jModelId: v })} placeholder={t("mw_settings.models.auth_model_id_placeholder")} className="h-[34px]" />
          </Field>
          <Field label={t("mw_settings.models.model_source")}>
            <MwInput aria-label={t("mw_settings.models.model_source")} value={draft.jModelSource} onChange={(v) => set({ jModelSource: v })} placeholder="private" className="h-[34px]" />
          </Field>
        </>
      ) : null}
    </>
  );
}

/** 提供商分组下拉（内置厂商分组 + 自定义）。悬浮条目时把 URL 交给表单预览。 */
function ProviderSelect(props: {
  value: string;
  onChange: (next: string) => void;
  onPreviewUrl: (url: string | null) => void;
}) {
  const groups = getModelProviderGroups();
  const items = [
    ...groups.flatMap((group) => group.providers.map((provider) => ({
      value: provider.label,
      label: provider.label,
    }))),
    { value: CUSTOM_PROVIDER_VALUE, label: t("mw_settings.models.custom_provider") },
  ];

  return (
    <Select
      value={props.value}
      items={items}
      onValueChange={(next) => {
        if (!next) return;
        props.onChange(next);
        props.onPreviewUrl(findProviderPresetByLabel(next)?.baseUrl ?? null);
      }}
    >
      <SelectTrigger
        aria-label={t("mw_settings.models.provider")}
        className="h-[34px] w-full rounded-[6px] border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-3 py-0 text-[14px] font-normal leading-6 text-[var(--mw-gray-1)] hover:border-[var(--mw-brand)] focus-visible:border-[var(--mw-brand)] focus-visible:ring-0 [font-family:var(--mw-font-family-cn)] dark:rounded-[3px] dark:!border-[var(--mw-settings-nav-active)] dark:!bg-[var(--mw-settings-nav-surface)] dark:!text-white dark:hover:!border-[var(--mw-brand)]"
      >
        <SelectValue placeholder={t("mw_settings.models.choose_provider")} />
      </SelectTrigger>
      {/* Portal 挂到 body，须显式指定 PingFang SC，否则分组标题与 Field 标签字体栈不一致 */}
      {/* Base UI's default `max-h-(--available-height)` can win utility ordering;
          keep this menu compact so the trailing custom-provider item remains discoverable. */}
      {/* Text colors use the MobileWork tokens directly so the portal follows the
          same light/dark source of truth as the surrounding form. */}
      <SelectContent
        side="bottom"
        sideOffset={0}
        align="start"
        className="!max-h-[420px] rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] py-1 text-[var(--mw-gray-1)] shadow-[var(--mw-select-popup-shadow)] ring-0 before:hidden [font-family:var(--mw-font-family-cn)] dark:!border-[var(--mw-settings-nav-active)] dark:!bg-[var(--mw-settings-nav-surface)]"
      >
        {groups.map((group) => (
          <SelectGroup key={group.vendor} className="p-0">
            <SelectLabel className="px-3 py-1 text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
              {group.vendor}
            </SelectLabel>
            {group.providers.map((provider) => (
              <SelectItem
                key={provider.label}
                value={provider.label}
                onMouseEnter={() => props.onPreviewUrl(provider.baseUrl)}
                  className="h-8 rounded-none py-0 pe-8 ps-7 text-[14px] font-normal leading-6 text-[var(--mw-gray-1)] focus:bg-[var(--mw-brand)] focus:text-[var(--primary-foreground)] data-highlighted:bg-[var(--mw-brand)] data-highlighted:text-[var(--primary-foreground)] data-selected:bg-[var(--mw-brand)] data-selected:text-[var(--primary-foreground)] dark:focus:bg-[var(--mw-settings-nav-active)] dark:focus:text-white dark:data-highlighted:bg-[var(--mw-settings-nav-active)] dark:data-highlighted:text-white dark:data-selected:bg-[var(--mw-settings-nav-active)] dark:data-selected:text-white"
              >
                {provider.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
        <SelectSeparator className="mx-0 my-1 bg-[var(--mw-gray-8)]" />
        <SelectItem
          value={CUSTOM_PROVIDER_VALUE}
          onMouseEnter={() => props.onPreviewUrl(null)}
          className="h-9 rounded-none py-0 pe-8 ps-3 text-[14px] font-normal leading-6 text-[var(--mw-gray-1)] focus:bg-[var(--mw-gray-9)] data-highlighted:bg-[var(--mw-gray-9)] data-selected:bg-[var(--mw-gray-9)] dark:focus:bg-[var(--mw-settings-nav-active)] dark:data-highlighted:bg-[var(--mw-settings-nav-active)] dark:data-selected:bg-[var(--mw-settings-nav-active)]"
        >
          ＋ {t("mw_settings.models.custom_provider")}
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

/** 「自定义」分组名(无法归入内置提供商时的兜底)。 */
const customGroupLabel = () => t("mw_settings.models.custom");

/** 推断一个已保存模型归属的提供商分组名。优先命中内置预设(按 baseUrl),
 *  其次取 name 中「提供商 · 模型」的前缀,最后归入「自定义」。 */
function providerLabelOf(m: ModelConfig): string {
  const preset = findProviderPresetByBaseUrl(m.baseUrl);
  if (preset) return preset.label;
  const sep = m.name.indexOf(" · ");
  if (sep > 0) return m.name.slice(0, sep).trim();
  return customGroupLabel();
}

type SavedModelGroup = { label: string; models: ModelConfig[] };

/** persist 的结果。弹窗是 modal、盖住了页面上的 syncError 横幅，所以失败原因必须
 *  回传给调用方，让它就地显示，否则用户只会看到「点了没反应」。 */
type PersistResult = { ok: true } | { ok: false; error: MobileWorkError };

/** 仅保留用户手动添加的模型(排除内置默认模型),并按提供商分组。 */
function groupSavedModels(models: ModelConfig[]): SavedModelGroup[] {
  const map = new Map<string, ModelConfig[]>();
  for (const m of models) {
    if (m.builtin) continue;
    const label = providerLabelOf(m);
    const list = map.get(label);
    if (list) list.push(m);
    else map.set(label, [m]);
  }
  return [...map.entries()]
    .map(([label, list]) => ({ label, models: list }))
    .sort((a, b) => {
      const aCustom = a.label === customGroupLabel();
      const bCustom = b.label === customGroupLabel();
      if (aCustom !== bCustom) return aCustom ? 1 : -1;
      return a.label.localeCompare(b.label);
    });
}

export function ModelsPage() {
  const [formMode, setFormMode] = useState<null | { mode: "add" } | { mode: "edit"; model: ModelConfig }>(null);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [deleting, setDeleting] = useState<ModelConfig | null>(null);
  const [models, setModels] = useState<ModelConfig[]>([]);
  // 源列表指纹：保存时带回主进程做乐观锁，避免拿陈旧列表覆盖别处的改动。
  const [revision, setRevision] = useState("");
  // 源已落盘、但 providers.jsonc 没写成时的提示（模型此刻还不可用）。
  const [syncError, setSyncError] = useState<MobileWorkError | null>(null);
  const [loadError, setLoadError] = useState<MobileWorkError | null>(null);
  // 收起的分组集合(按分组名)。默认全部展开。
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  // 官方（内置）模型的 MAF 合规检测总开关。默认关闭，主动关闭时仍需二次确认。
  const [officialMaf, setOfficialMafState] = useState<boolean>(DEFAULT_MAF_ENABLED);
  const [mafConfirmOpen, setMafConfirmOpen] = useState(false);
  // 自定义模型配置入口默认开放，由主进程返回开关结果；读取成功前不展示。
  // 显式关闭时仅隐藏新增/编辑入口，已保存模型照常展示。
  const [customModelEntryEnabled, setCustomModelEntryEnabled] = useState(false);
  const workspaceRoot = useActiveWorkspaceRoot();

  const refresh = useCallback(async () => {
    try {
      const state = await listModelsWithState();
      setModels(state.models);
      setRevision(state.revision);
      setOfficialMafState(state.officialMaf);
      setCustomModelEntryEnabled(state.customModelEntryEnabled);
      setLoadError(null);
    } catch (error) {
      // models.json 损坏时如实报错。过去这里 catch 成空列表，随后任意一次保存
      // 都会把空列表固化，把「读失败」变成「数据永久丢失」。
      setLoadError(resolveMobileWorkBoundaryError(error, "modelConfigReadbackFailed", "model"));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 仅展示用户手动添加的模型,并按提供商分组(排除内置默认模型)。
  const savedGroups = useMemo(() => groupSavedModels(models), [models]);

  const toggleGroup = (label: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  /**
   * 落盘并投影。saveModels 现在以整份列表为准写 providers.jsonc（含删除），
   * 所以这里不再逐条 engineRegisterGlobalModelProvider——那条老路只会 upsert、
   * 从不删除，正是「删掉的模型仍留在选择器里」的来源。
   *
   * 投影失败时如实报「已保存但尚未生效」，而不是假装成功。
   */
  const persist = async (next: ModelConfig[], focus?: ModelConfig): Promise<PersistResult> => {
    setModels(next);
    const result = await saveModels(next, { expectedRevision: revision });

    if (!result.ok) {
      const error = resolveMobileWorkBoundaryError(result, "modelConfigWriteFailed", "model");
      setSyncError(error);
      await refresh();
      return { ok: false, error };
    }
    if (result.revision) setRevision(result.revision);

    if (result.projection?.ok === false) {
      const error = resolveMobileWorkBoundaryError(
        result.projection,
        "modelConfigWriteFailed",
        "model",
      );
      setSyncError(error);
      return { ok: false, error };
    }
    setSyncError(null);
    invalidateMafRuntimeCache();
    invalidateUserModelProviderIdsCache();
    // 本地台账已落盘：立刻通知首页/选择器刷新「已停用」集合，不依赖引擎 reload
    // 是否 deferred（忙时 reload 会跳过，否则工具栏会继续按旧 modelID 显示）。
    dispatchWorkspaceModelsInvalidated({ reason: "model-config" });

    // Hot-reload the running engine so the projection shows up in the session
    // model picker (provider.list) without an app restart.
    try {
      const root = workspaceRoot || (await resolveActiveWorkspaceRoot());
      if (root) await reloadActiveWorkspaceEngine();
    } catch (error) {
      const presentation = resolveMobileWorkBoundaryError(error, "ipcDesktopFailed", "model");
      setSyncError(presentation);
      return { ok: false, error: presentation };
    }

    if (focus?.enabled && focus.baseUrl.trim() && focus.modelId.trim() && modelCredsOk(focus)) {
      try {
        window.localStorage.setItem(MODEL_PREF_KEY, `${focus.id}/${focus.modelId}`);
      } catch {
        /* ignore */
      }
    }
    return { ok: true };
  };

  const handleAdd = async (model: ModelConfig) => {
    await persist([...models.filter((m) => m.id !== model.id), model], model);
    setFormMode(null);
  };

  const handleSaveEdit = async (model: ModelConfig) => {
    await persist(models.map((m) => (m.id === model.id ? model : m)), model);
    setFormMode(null);
  };

  /** JSON 弹窗的保存：用编辑结果整体替换用户模型，内置项原样带回（否则
   *  saveModels 重建 defaultDisabled 时会把用户关掉的内置模型重新打开）。 */
  const handleJsonSubmit = (userModels: ModelConfig[]): Promise<PersistResult> =>
    persist(mergeUserModels(models, userModels));

  const handleToggle = async (id: string, enabled: boolean) => {
    const target = models.find((m) => m.id === id);
    if (!target) return;
    const updated = { ...target, enabled };
    await persist(models.map((m) => (m.id === id ? updated : m)), enabled ? updated : undefined);
  };

  /** 官方模型 MAF 开关。开启直接生效;关闭是「主动放弃安全防护」,先二次确认。 */
  const applyOfficialMaf = async (enabled: boolean) => {
    const previous = officialMaf;
    setOfficialMafState(enabled);
    const result = await setOfficialMaf(enabled);
    if (!result.ok) {
      // 没落盘就别让开关停在「已生效」的样子上——那会谎报一个不存在的状态。
      setOfficialMafState(previous);
      toast.error(formatMobileWorkErrorTitle(result.error), {
        description: result.error.description,
      });
      return;
    }
    invalidateMafRuntimeCache();
    invalidateUserModelProviderIdsCache();
  };

  const confirmRemove = async () => {
    if (!deleting) return;
    // 删除同样走整份投影，provider 会真正从 providers.jsonc 里移除。
    await persist(models.filter((m) => m.id !== deleting.id));
    setDeleting(null);
  };

  return (
    <div className="flex flex-col gap-6 [font-family:var(--mw-font-family-cn)]">
      <MwPageTitle className="leading-7 font-medium">{t("mw_settings.models.title")}</MwPageTitle>

      {loadError ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-[10px] border border-[var(--mw-danger)]/40 bg-[var(--mw-danger)]/10 px-4 py-3"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--mw-danger)]" />
          <MobileWorkErrorDisplay
            error={loadError}
            variant="standard"
            titleClassName="text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]"
            descriptionClassName="mt-1 text-[13px] leading-5 text-[var(--mw-gray-3)]"
          />
        </div>
      ) : null}

      {/* 源已落盘但投影未生效：模型此刻还不会出现在会话里，必须如实告知。 */}
      {syncError ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-4 rounded-[10px] border border-[var(--mw-warning)]/40 bg-[var(--mw-warning)]/10 px-4 py-3"
        >
          <div className="flex min-w-0 items-start gap-3">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--mw-warning)]" />
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-[14px] font-medium text-[var(--mw-gray-1)]">
                {t("mw_settings.models.sync_pending")}
              </span>
              <MobileWorkErrorDisplay
                error={syncError}
                variant="standard"
                titleClassName="text-[13px] font-medium leading-5 text-[var(--mw-gray-1)]"
                descriptionClassName="text-[13px] leading-5 text-[var(--mw-gray-3)]"
              />
            </div>
          </div>
          <MwButton variant="secondary" size="sm" className="shrink-0" onClick={() => void persist(models)}>
            {t("mw_settings.models.retry_sync")}
          </MwButton>
        </div>
      ) : null}

      {/* 主进程开关控制「添加模型」与 models.json 编辑入口，开发态与安装态口径一致。 */}
      {customModelEntryEnabled ? (
      <div className="flex items-center justify-between gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
            {t("mw_settings.models.local_config")}
          </span>
          <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
            {t("mw_settings.models.local_config_prefix")}
            <button
              type="button"
              onClick={() => setJsonOpen(true)}
              // models.json 读失败时 models 停留在初始 []，此时放行编辑等于让用户
              // 拿一份空列表覆盖真实数据。页面顶部已有 loadError 横幅说明原因。
              disabled={Boolean(loadError)}
              className="text-[var(--mw-brand)] hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:no-underline"
            >
              {" "}
              ./mobilework/models.json{" "}
            </button>
            {t("mw_settings.models.local_config_suffix")}
          </span>
        </div>
        <MwButton
          variant="secondary"
          size="sm"
          className={cn("gap-1 border-[var(--mw-brand)] px-3 text-[16px] leading-6 text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]", MW_DARK_BRAND_BUTTON)}
          onClick={() => setFormMode({ mode: "add" })}
        >
          <Plus className="size-4" />
          {t("mw_settings.models.add")}
        </MwButton>
      </div>
      ) : null}

      {/* 官方模型配置 —— 内置模型的定义由代码持有、从不落盘，所以它们的 MAF 只能是
          一个整体开关（与高保真一致），而不是逐模型的。 */}
      <div className="flex flex-col gap-4">
        <span className="text-[18px] font-normal leading-[26px] text-[var(--mw-gray-3)]">
          {t("mw_settings.models.official_config")}
        </span>
        <div className="flex items-center justify-between gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
              {t("mw_settings.models.maf_firewall")}
            </span>
            <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
              {t("mw_settings.models.maf_firewall_description")}
            </span>
          </div>
          <MwSwitch
            checked={officialMaf}
            aria-label={t("mw_settings.models.maf_firewall_aria")}
            tone="success"
            onCheckedChange={(next) => {
              if (next) void applyOfficialMaf(true);
              else setMafConfirmOpen(true);
            }}
          />
        </div>
      </div>

      {/* 已保存模型 —— 仅用户手动添加的模型，按提供商分组、可收起/展开。
          入口屏蔽且无存量模型时整区隐藏（不再出现「点击添加模型」空态引导）；
          有存量模型时保留展示与启停/编辑/删除——屏蔽的只是新增入口。 */}
      {customModelEntryEnabled || savedGroups.length > 0 ? (
      <div className="flex flex-col gap-4">
        <span className="text-[18px] font-normal leading-[26px] text-[var(--mw-gray-3)]">
          {t("mw_settings.models.saved_models")}
        </span>
        {savedGroups.length === 0 ? (
          <div className="rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-6 text-center text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
            {t("mw_settings.models.empty")}
          </div>
        ) : null}
        {savedGroups.map((group) => {
          const collapsed = collapsedGroups.has(group.label);
          const Chevron = collapsed ? ChevronRight : ChevronDown;
          return (
            <div key={group.label} className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => toggleGroup(group.label)}
                aria-expanded={!collapsed}
                className="flex items-center gap-2 rounded-[8px] px-1 py-1 text-left transition-colors hover:bg-[var(--mw-hover)]"
              >
                <Chevron className="size-4 shrink-0 text-[var(--mw-gray-3)]" />
                <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">{group.label}</span>
                <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">{group.models.length}</span>
              </button>
              {collapsed
                ? null
                : group.models.map((model) => (
                    <div
                      key={model.id}
                      className="flex items-center justify-between gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3.5"
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
                            {model.name}
                          </span>
                          {model.enabled ? <MwBadge tone="success">{t("mw_settings.models.enabled")}</MwBadge> : null}
                          {model.auth && model.auth.type !== "bearer" ? (
                            <MwBadge tone="neutral">{t(signatureLabelKey(model.auth.type))}</MwBadge>
                          ) : null}
                        </div>
                        <span className="truncate text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
                          {t("mw_settings.models.custom_protocol", { model: model.modelId })}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <MwSwitch
                          checked={model.enabled}
                          onCheckedChange={(next) => void handleToggle(model.id, next)}
                          aria-label={t(model.enabled ? "mw_settings.models.disable_named" : "mw_settings.models.enable_named", { name: model.name })}
                        />
                        <button
                          type="button"
                          aria-label={t("mw_settings.models.edit_named", { name: model.name })}
                          onClick={() => setFormMode({ mode: "edit", model })}
                          className="flex size-8 items-center justify-center rounded-[6px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)] hover:text-[var(--mw-brand)]"
                        >
                          <Pencil className="size-4" />
                        </button>
                        <button
                          type="button"
                          aria-label={t("mw_settings.models.delete_named", { name: model.name })}
                          onClick={() => setDeleting(model)}
                          className="flex size-8 items-center justify-center rounded-[6px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)] hover:text-[var(--mw-danger)]"
                        >
                          <Trash2 className="size-4" />
                        </button>
                      </div>
                    </div>
                  ))}
            </div>
          );
        })}
      </div>
      ) : null}

      {/* R3：语音 / 视频服务地址（从系统设置下沉）——暂时隐藏，保留组件以便后续恢复 */}
      {/* <ServiceEndpointsSection /> */}

      {formMode ? (
        <ModelFormDialog
          mode={formMode.mode}
          model={formMode.mode === "edit" ? formMode.model : undefined}
          existingIds={models.map((m) => m.id)}
          onClose={() => setFormMode(null)}
          onSave={formMode.mode === "edit" ? handleSaveEdit : handleAdd}
        />
      ) : null}
      {jsonOpen ? (
        <ModelsJsonDialog
          userModels={models.filter((m) => !m.builtin)}
          builtinIds={models.filter((m) => m.builtin).map((m) => m.id)}
          onSubmit={handleJsonSubmit}
          onClose={() => setJsonOpen(false)}
        />
      ) : null}
      <MwConfirmDialog
        open={mafConfirmOpen}
        onOpenChange={setMafConfirmOpen}
        title={t("mw_settings.models.maf_off_title")}
        description={t("mw_settings.models.maf_off_description")}
        tone="danger"
        onConfirm={() => {
          setMafConfirmOpen(false);
          void applyOfficialMaf(false);
        }}
      />
      <MwConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={t("mw_settings.models.delete_title")}
        description={deleting ? t("mw_settings.models.delete_description", { name: deleting.name }) : ""}
        confirmLabel={t("mw_settings.common.delete")}
        tone="danger"
        onConfirm={() => void confirmRemove()}
      />
    </div>
  );
}

/** 语音识别 / 短剧视频生成服务地址（R3 下沉）。 */
function ServiceEndpointsSection() {
  const accountId = useAccountId();
  const [asrWsUrl, setAsrWsUrl] = useState(DEFAULT_ASR_WS_URL);
  const [asrContinuousDefault, setAsrContinuousDefault] = useState(false);
  const [seedanceBaseUrl, setSeedanceBaseUrl] = useState(DEFAULT_SEEDANCE_BASE_URL);
  const [seedanceTesting, setSeedanceTesting] = useState(false);

  useEffect(() => {
    let alive = true;
    void readAsrConfig(accountId).then((cfg) => {
      if (!alive) return;
      setAsrWsUrl(cfg.wsUrl || DEFAULT_ASR_WS_URL);
      setAsrContinuousDefault(cfg.continuousDefault);
    });
    void readSeedanceConfig(accountId).then((cfg) => {
      if (!alive) return;
      setSeedanceBaseUrl(cfg.baseUrl || DEFAULT_SEEDANCE_BASE_URL);
    });
    return () => {
      alive = false;
    };
  }, [accountId]);

  const testSeedanceConnection = async () => {
    setSeedanceTesting(true);
    try {
      const res = await seedanceDiscover(seedanceBaseUrl.trim());
      if (!res.ok) {
        toast.error(t("mw_settings.models.connection_failed"), { description: res.error ? describeSessionError(res.error, res.error) : t("mw_settings.models.address_unreachable") });
      } else if (!res.hasSeedance) {
        toast.warning(t("mw_settings.models.seedance_missing"), {
          description: t("mw_settings.models.seedance_missing_description"),
        });
      } else {
        toast.success(t("mw_settings.models.connection_ok"), { description: t("mw_settings.models.seedance_found") });
      }
    } finally {
      setSeedanceTesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <span className="text-[18px] font-normal leading-[26px] text-[var(--mw-gray-3)]">{t("mw_settings.models.media_services")}</span>
      <div className="flex flex-col gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3.5">
        <ServiceRow
          title={t("mw_settings.models.asr_url")}
          description={t("mw_settings.models.asr_url_description")}
          control={
            <MwInput
              aria-label={t("mw_settings.models.asr_url")}
              className="w-[280px]"
              value={asrWsUrl}
              placeholder={DEFAULT_ASR_WS_URL}
              onChange={(next) => {
                setAsrWsUrl(next);
                void writeAsrWsUrl(accountId, next);
              }}
            />
          }
        />
        <ServiceRow
          title={t("mw_settings.models.continuous_listening")}
          description={t("mw_settings.models.continuous_listening_description")}
          control={
            <MwSwitch
              aria-label={t("mw_settings.models.continuous_listening_aria")}
              checked={asrContinuousDefault}
              onCheckedChange={(next) => {
                setAsrContinuousDefault(next);
                void writeAsrContinuousDefault(accountId, next);
              }}
            />
          }
        />
        <ServiceRow
          last
          title={t("mw_settings.models.seedance_url")}
          description={t("mw_settings.models.seedance_url_description")}
          control={
            <div className="flex items-center gap-2">
              <MwInput
                aria-label={t("mw_settings.models.seedance_url")}
                className="w-[280px]"
                value={seedanceBaseUrl}
                placeholder={DEFAULT_SEEDANCE_BASE_URL}
                onChange={(next) => {
                  setSeedanceBaseUrl(next);
                  void writeSeedanceBaseUrl(accountId, next);
                }}
              />
              <MwButton
                variant="secondary"
                size="sm"
                disabled={seedanceTesting}
                onClick={() => void testSeedanceConnection()}
              >
                {seedanceTesting ? t("mw_settings.models.testing") : t("mw_settings.models.test_connection")}
              </MwButton>
            </div>
          }
        />
      </div>
    </div>
  );
}

function ServiceRow(props: {
  title: string;
  description: string;
  control: ReactNode;
  last?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-6",
        !props.last && "border-b border-[var(--mw-gray-7)] pb-4",
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
          {props.title}
        </span>
        <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">{props.description}</span>
      </div>
      <div className="shrink-0">{props.control}</div>
    </div>
  );
}

/** 统一的「添加 / 修改模型」弹窗（共用一个组件，PRD §3.4）。 */
function ModelFormDialog(props: {
  mode: "add" | "edit";
  model?: ModelConfig;
  existingIds: string[];
  onClose: () => void;
  onSave: (model: ModelConfig) => void | Promise<void>;
}) {
  const editing = props.mode === "edit" && props.model;
  const initialPreset = editing ? findProviderPresetByBaseUrl(props.model!.baseUrl) : undefined;

  const [providerValue, setProviderValue] = useState<string>(() =>
    editing ? (initialPreset?.label ?? CUSTOM_PROVIDER_VALUE) : "",
  );
  const [customBaseUrl, setCustomBaseUrl] = useState<string>(() =>
    editing && !initialPreset ? props.model!.baseUrl : "",
  );
  const [modelName, setModelName] = useState<string>(() => props.model?.modelId ?? "");
  const [authDraft, setAuthDraft] = useState<AuthDraft>(() =>
    props.model ? authDraftFromConfig(props.model) : emptyAuthDraft(),
  );
  // 新建或旧配置缺少字段时默认关闭，保留已有的显式选择。
  const [mafEnabled, setMafEnabled] = useState<boolean>(() => resolveMafEnabled(props.model?.mafEnabled));
  // 缺省 text——未声明输入模态的模型一律按纯文本处理(图片落盘、由模型用工具读取)。
  const [inputModality, setInputModality] = useState<"text" | "image">(() =>
    props.model?.inputModality === "image" ? "image" : "text",
  );
  const [inputLimit, setInputLimit] = useState<string>(() => props.model?.limit?.input?.toString() ?? "");
  const [outputLimit, setOutputLimit] = useState<string>(() => props.model?.limit?.output?.toString() ?? "");
  const [providerUrlPreview, setProviderUrlPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const providerFieldRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!providerUrlPreview) return;
    const dismissPreview = (event: PointerEvent) => {
      if (event.target instanceof Node && providerFieldRef.current?.contains(event.target)) return;
      setProviderUrlPreview(null);
    };
    document.addEventListener("pointerdown", dismissPreview, true);
    return () => document.removeEventListener("pointerdown", dismissPreview, true);
  }, [providerUrlPreview]);

  const isCustom = providerValue === CUSTOM_PROVIDER_VALUE;
  const preset = isCustom ? undefined : findProviderPresetByLabel(providerValue);
  const baseUrl = (isCustom ? customBaseUrl : (preset?.baseUrl ?? "")).trim();
  const providerName = isCustom ? t("mw_settings.models.custom") : (preset?.label ?? "");

  const canSave =
    providerValue.length > 0 &&
    (!isCustom || customBaseUrl.trim().length > 0) &&
    modelName.trim().length > 0 &&
    baseUrl.length > 0 &&
    authCredsOk(authDraft) &&
    tokenLimitDraftValid(inputLimit) &&
    tokenLimitDraftValid(outputLimit) &&
    !saving;

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    const trimmedModel = modelName.trim();
    const { auth, apiKey } = buildAuth(authDraft);
    const input = parseTokenLimitDraft(inputLimit);
    const output = parseTokenLimitDraft(outputLimit);
    const limit = input === undefined && output === undefined ? undefined : { input, output };
    // 只在选了 image 时落字段——models.json 里不写默认值,与 limit 的省略习惯一致。
    const modalitiesInput = inputModality === "image" ? "image" : undefined;
    if (editing) {
      await props.onSave({
        ...props.model!,
        name: `${providerName} · ${trimmedModel}`,
        baseUrl,
        apiKey,
        modelId: trimmedModel,
        auth,
        mafEnabled,
        limit,
        inputModality: modalitiesInput,
      });
      return;
    }
    let id = `${providerName}-${trimmedModel}`.replace(/[^a-zA-Z0-9_-]/g, "-");
    while (props.existingIds.includes(id)) id = `${id}-1`;
    await props.onSave({
      id,
      name: `${providerName} · ${trimmedModel}`,
      baseUrl,
      apiKey,
      modelId: trimmedModel,
      enabled: true,
      auth,
      mafEnabled,
      limit,
      inputModality: modalitiesInput,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 rounded-[8px] bg-[var(--mw-dialog-surface)] p-6 shadow-[var(--mw-account-dialog-shadow)] sm:max-w-[576px] [font-family:var(--mw-font-family-cn)]"
      >
        {/* 稿 46:32384 / 46:32352：标题 20/28 Medium Gray1；副标题 14/22 Gray3 */}
        <div className="flex shrink-0 items-start justify-between">
          <DialogTitle className="text-[20px] font-medium leading-7 text-[var(--mw-gray-1)]">
            {editing ? t("mw_settings.models.edit") : t("mw_settings.models.add")}
          </DialogTitle>
          <button
            type="button"
            onClick={props.onClose}
            aria-label={t("mw_settings.common.close")}
            className="flex size-6 items-center justify-center text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]"
          >
            <X size={16} />
          </button>
        </div>
        <p className="mt-2 shrink-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
          {t("mw_settings.models.form_protocol_hint")}
        </p>
        <div className="mt-6 flex min-h-0 flex-col gap-6 overflow-y-auto overscroll-contain">
          <div ref={providerFieldRef}>
            <Field
              label={
                <span className="flex min-w-0 items-center gap-3">
                  <span className="shrink-0">{t("mw_settings.models.provider")}</span>
                  {providerUrlPreview ? (
                    <span
                      title={providerUrlPreview}
                      className="min-w-0 truncate rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-3 py-1 font-mono text-[12px] leading-5 text-[var(--mw-gray-2)] shadow-[var(--mw-select-popup-shadow)] dark:border-[var(--mw-settings-nav-active)] dark:bg-[var(--mw-settings-nav-surface)] dark:text-white"
                    >
                      {providerUrlPreview}
                    </span>
                  ) : null}
                </span>
              }
            >
              <ProviderSelect
                value={providerValue}
                onChange={setProviderValue}
                onPreviewUrl={setProviderUrlPreview}
              />
            </Field>
          </div>

          {isCustom ? (
            <Field label={t("mw_settings.models.base_url")}>
              <MwInput
                aria-label={t("mw_settings.models.base_url")}
                value={customBaseUrl}
                onChange={setCustomBaseUrl}
                placeholder="https://api.example.com/v1"
                className="h-[34px]"
              />
            </Field>
          ) : null}

          <AuthFields draft={authDraft} onChange={setAuthDraft} />

          <Field label={authDraft.authType === "juzhi" ? t("mw_settings.models.model_name_juzhi") : t("mw_settings.models.model_name")}>
            <MwInput
              aria-label={t("mw_settings.models.model_name")}
              value={modelName}
              onChange={setModelName}
              placeholder={t("mw_settings.models.model_name_placeholder")}
              className="h-[34px]"
            />
          </Field>

          {/* 高级配置:图片输入 checkbox(设计稿:16px 标题 + 14px 标签 + 16×16 复选框) */}
          <div className="flex flex-col gap-2">
            <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
              {t("mw_settings.models.advanced_config")}
            </span>
            <div
              role="checkbox"
              aria-checked={inputModality === "image"}
              aria-label={t("mw_settings.models.image_input")}
              tabIndex={0}
              onClick={() => setInputModality(inputModality === "image" ? "text" : "image")}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  setInputModality(inputModality === "image" ? "text" : "image");
                }
              }}
              className="flex cursor-pointer select-none items-center gap-2 pt-1"
            >
              <span
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-[2px] border transition-colors",
                  inputModality === "image"
                    ? "border-[var(--mw-brand)] bg-[var(--mw-brand)]"
                    : "border-[var(--mw-gray-6)] bg-[var(--mw-surface)] hover:border-[var(--mw-brand)]",
                )}
              >
                {inputModality === "image" ? (
                  <svg viewBox="0 0 10 7" className="size-[10px]" fill="none" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M1 3.5L3.5 6L9 1" />
                  </svg>
                ) : null}
              </span>
              <div className="group relative inline-flex items-center">
                <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-2)]">
                  {t("mw_settings.models.image_input")}
                </span>
                <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden -translate-y-1/2 whitespace-nowrap rounded-[4px] border border-[var(--mw-gray-6)] bg-white px-3 py-1.5 text-[12px] leading-5 text-[var(--mw-gray-1)] shadow-md group-hover:block">
                  {t("mw_settings.models.image_input_tip")}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <TokenLimitField
                label={t("mw_settings.models.input_limit")}
                value={inputLimit}
                onChange={setInputLimit}
                presets={INPUT_TOKEN_PRESETS}
              />
              <TokenLimitField
                label={t("mw_settings.models.output_limit")}
                value={outputLimit}
                onChange={setOutputLimit}
                presets={OUTPUT_TOKEN_PRESETS}
              />
            </div>
          </div>

          {/* 稿：MAF 标签 14/22 Medium Gray1；开关 Color/success #22CE76 */}
          <div className="flex flex-col gap-2">
            <span className="inline-flex items-center gap-2 text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
              {t("mw_settings.models.maf_guard")}
              <MwHelpTip
                label={t("mw_settings.models.maf_guard")}
                text={t("mw_settings.models.maf_guard_tip")}
              />
            </span>
            <MwSwitch
              checked={mafEnabled}
              onCheckedChange={setMafEnabled}
              tone="success"
              aria-label={t("mw_settings.models.maf_guard")}
            />
          </div>
        </div>

        <div className="flex shrink-0 justify-center gap-8 pt-6">
          <MwButton
            variant="secondary"
            className="h-10 w-[194px] text-[14px] leading-6 text-[var(--mw-gray-2)]"
            onClick={props.onClose}
          >
            {t("mw_settings.common.cancel")}
          </MwButton>
          <MwButton
            variant="primary"
            className="h-10 w-[194px] text-[14px] leading-6"
            disabled={!canSave}
            onClick={() => void submit()}
          >
            {saving
              ? t("mw_settings.common.saving")
              : editing
                ? t("mw_settings.common.save")
                : t("common.submit")}
          </MwButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 本地配置文件 JSON 编辑弹窗：只编辑**用户自建**模型（内置模型的 endpoint/key 由代码
 * 持有，在这里改会被 saveModels 静默丢弃，展示出来纯属误导）。
 *
 * 保存不走自己的 saveModels，而是回调 onSubmit → 页面的 persist()：乐观锁、投影失败
 * 提示、MAF 缓存失效、引擎热重载四件事必须与主列表增删改完全一致。此前这里是 persist
 * 的残缺副本、漏了热重载，所以「改完要重启才生效」。
 *
 * 初始内容来自页面已加载的 models，而不是再 listModels() 一次：与 revision 同源，
 * 乐观锁才成立；也顺带堵掉了「读失败 → 内容变成 [] → 保存清空全部自建模型」的路径。
 */
function ModelsJsonDialog(props: {
  userModels: ModelConfig[];
  builtinIds: string[];
  onSubmit: (models: ModelConfig[]) => Promise<PersistResult>;
  onClose: () => void;
}) {
  const { userModels } = props;
  const [text, setText] = useState(() => toModelsJsonText(userModels));
  const [error, setError] = useState<string | MobileWorkError | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const parsed = parseModelsJson(text, { builtinIds: props.builtinIds });
    if (!parsed.ok) {
      setError(t(parsed.error.key, parsed.error.params));
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const result = await props.onSubmit(parsed.models);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      props.onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--mw-settings-overlay)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t("mw_settings.models.json_dialog")}
    >
      <div className="flex max-h-[90vh] w-full max-w-[640px] flex-col overflow-hidden rounded-[8px] bg-[var(--mw-surface)] shadow-[var(--mw-account-dialog-shadow)]">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--mw-gray-6)] px-4">
          <span className="font-mono text-[13px] text-[var(--mw-gray-1)]">./mobilework/models.json</span>
          <button
            type="button"
            onClick={props.onClose}
            aria-label={t("mw_settings.common.close")}
            className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
          >
            <X size={18} />
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
          <span className="text-[13px] leading-5 text-[var(--mw-gray-3)]">
            {t("mw_settings.models.json_builtin_hint")}
          </span>
          <textarea
            aria-label={t("mw_settings.models.json_content")}
            value={text}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            className="min-h-[280px] flex-1 resize-none rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-gray-9)] p-3 font-mono text-[12px] leading-5 text-[var(--mw-gray-1)] outline-none focus:border-[var(--mw-brand)]"
          />
          {error ? (
            typeof error === "string" ? (
              <span className="text-[13px] text-[var(--mw-danger)]">{error}</span>
            ) : (
              <MobileWorkErrorDisplay
                error={error}
                variant="standard"
                titleClassName="text-[13px] font-medium text-[var(--mw-danger)]"
                descriptionClassName="text-[13px] text-[var(--mw-danger)]"
              />
            )
          ) : null}
        </div>
        <footer className="flex shrink-0 justify-end gap-3 border-t border-[var(--mw-gray-6)] px-4 py-3">
          <MwButton variant="secondary" size="sm" onClick={props.onClose}>
            {t("mw_settings.common.cancel")}
          </MwButton>
          <MwButton variant="primary" size="sm" disabled={saving} onClick={() => void save()}>
            {saving ? t("mw_settings.common.saving") : t("mw_settings.common.save")}
          </MwButton>
        </footer>
      </div>
    </div>
  );
}
