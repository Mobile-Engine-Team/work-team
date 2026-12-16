import { prefsStorageKeyFor } from "../../app/lib/preferences-storage";
import { useAuth } from "../domains/auth/auth-provider";
import { isDesktopRuntime } from "@/app/utils";
/** @jsxImportSource react */
import {
  createContext,
  useCallback,
  use,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  useState,
  type ReactNode,
} from "react";

import { coerceReleaseChannel } from "../../app/lib/release-channels";
import type { ModelRef, ReleaseChannel } from "../../app/types";
import { getIdentitySnapshot, subscribeIdentitySnapshot } from "@/app/lib/execution-identity";
import { getWorkspaceRegistrationSnapshot, subscribeWorkspaceRegistrations } from "@/app/lib/workspace-registration";
import { syncDefaultRuntimeModel, syncWorkspaceRuntimeModel } from "./model-runtime-sync";
import {
  normalizeSessionLastModelMap,
  normalizeWorkspaceModelById,
  normalizeRememberedModel,
  readStoredDefaultModel,
  type RememberedModel,
} from "./model-config";

export type AgentTone = "concise" | "rigorous" | "friendly";
export type SendMessageShortcut = "enter" | "mod-enter";
export type DefaultExecutionMode = "local" | "cloud";

export type LocalPreferences = {
  showThinking: boolean;
  modelVariant: string | null;
  defaultModel: ModelRef | null;
  /** Last valid model chosen independently for each workspace. */
  workspaceModelById: Record<string, ModelRef>;
  /**
   * 用户级「模型切换记忆」:新建任务草稿默认勾选的、上次最后切换的模型
   * (picker 选中即写入,无需发送)。null = 从未切换过,草稿回落【自动模型】。
   * 与 workspaceModelById(工作区默认模型,设置语义)是两个不同的事实,勿合并。
   */
  lastSwitchedModel: RememberedModel | null;
  /**
   * 会话级「模型切换记忆」:每个任务最后一次切换的模型,打开历史任务时
   * 默认勾选。key 为 sessionModelKey(workspaceId, sessionId)。写入收敛在
   * rememberModelSwitch(domains/session/model-switch-memory.ts),带 LRU 淘汰。
   */
  sessionLastModelByKey: Record<string, RememberedModel>;
  /**
   * Release channel the desktop app is subscribed to. Defaults to
   * "stable". Alpha is only honored on macOS; the updater helper falls
   * back to stable elsewhere.
   */
  releaseChannel: ReleaseChannel;
  featureFlags: {
    microsandboxCreateSandbox: boolean;
  };
  /**
   * Set to true once the first-run default workspace has been created
   * (auto-create in session-route, or the user's first manual create).
   * Startup helpers such as scratch-bootstrap wait for it before running.
   */
  hasCompletedOnboarding: boolean;
  /**
   * Product analytics preference (legacy). White-label MobileWork disables all
   * external analytics regardless of this flag — no data leaves the machine.
   * Retained only for settings/state compatibility.
   */
  analyticsEnabled: boolean;
  /**
   * Override for the default workspace folder used when a task is started without
   * an explicitly selected workspace. Converged: no separate scratch workspace —
   * the automation / quick-task fallback reuses the single isDefault default
   * workspace. When null, uses the desktop's account-specific folder; this override only
   * affects the initial create location. Editable in Settings → 通用.
   */
  scratchFolderPath: string | null;
  sendMessageShortcut: SendMessageShortcut;
  /** 「新建任务」应用内快捷键(归一化组合串，如 "mod+n"；mod = mac ⌘ / win Ctrl)。 */
  newTaskShortcut: string;
  defaultExecutionMode: DefaultExecutionMode;
  sandboxEnabled: boolean;
  agentTone: AgentTone;
  customInstruction: string;
  /** Soft cap injected into the Trading Agent Team lead's prompt: max stocks
   *  analyzed concurrently when a request spans multiple stocks. */
  tradingConcurrencyCap: number;
  homeSceneOrder: string[];
  pluginSecurityScanEnabled: boolean;
  uploadDiagnosticsEnabled: boolean;
  taskLogRetentionDays: 30 | 90 | 180;
  /** 加载欢迎语：「思考中/正在回复」状态行右侧轮播文案；「不再显示」关闭后可在 设置→个性化 重开。 */
  showLoadingTips: boolean;
};

export type LocalContextValue = {
  prefs: LocalPreferences;
  setPrefs: (updater: (previous: LocalPreferences) => LocalPreferences) => void;
  ready: boolean;
  hydratedAccountId: string | null;
  hydratedKey: string;
};

const LocalContext = createContext<LocalContextValue | undefined>(undefined);

export const DEFAULT_SHOW_THINKING = true;

const INITIAL_PREFS: LocalPreferences = {
  showThinking: DEFAULT_SHOW_THINKING,
  modelVariant: null,
  defaultModel: null,
  workspaceModelById: {},
  lastSwitchedModel: null,
  sessionLastModelByKey: {},
  releaseChannel: "stable",
  featureFlags: { microsandboxCreateSandbox: true },
  hasCompletedOnboarding: false,
  analyticsEnabled: true,
  scratchFolderPath: null,
  sendMessageShortcut: "enter",
  newTaskShortcut: "mod+n",
  defaultExecutionMode: "local",
  sandboxEnabled: true,
  agentTone: "concise",
  customInstruction: "",
  tradingConcurrencyCap: 2,
  homeSceneOrder: [],
  pluginSecurityScanEnabled: true,
  uploadDiagnosticsEnabled: true,
  taskLogRetentionDays: 90,
  showLoadingTips: true,
};

function readPersisted<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") {
      return { ...fallback, ...(parsed as Record<string, unknown>) } as T;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function writePersisted(key: string, value: unknown) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

/** 从指定键水合偏好（含既有归一化与 defaultModel 兜底）。 */
function hydratePrefs(key: string): LocalPreferences {
  const persisted = readPersisted(key, INITIAL_PREFS);
  const normalized = {
    ...persisted,
    workspaceModelById: normalizeWorkspaceModelById(
      persisted.workspaceModelById,
    ),
    lastSwitchedModel: normalizeRememberedModel(persisted.lastSwitchedModel),
    sessionLastModelByKey: normalizeSessionLastModelMap(
      persisted.sessionLastModelByKey,
    ),
  };
  if (persisted.defaultModel) {
    return normalized;
  }
  return {
    ...normalized,
    defaultModel: readStoredDefaultModel(),
  };
}

type LocalProviderProps = {
  children: ReactNode;
};

type SyncedModels = {
  scope: string | null;
  registrations: ReturnType<typeof getWorkspaceRegistrationSnapshot>;
  workspaces: Record<string, ModelRef>;
  defaultModel: ModelRef | null;
};

export function LocalProvider({ children }: LocalProviderProps) {
  // 偏好只跟随主进程已经提交的账号身份。
  const auth = useAuth();
  const identity = useSyncExternalStore(subscribeIdentitySnapshot, getIdentitySnapshot);
  const registrations = useSyncExternalStore(subscribeWorkspaceRegistrations, getWorkspaceRegistrationSnapshot);
  const prefsAccountId = isDesktopRuntime()
    ? identity.phase === "idle" ? identity.identity?.accountId ?? null : null
    : auth.account?.id ?? null;
  const storageKey = prefsStorageKeyFor(prefsAccountId);
  // prefs 与它水合自的键绑定在同一状态里：换键后、新键水合完成前，写回
  // effect 能识别「这份 prefs 不属于当前键」，防止把上一账号的偏好写进新键。
  const [prefsState, setPrefsState] = useState<{ key: string; value: LocalPreferences }>(
    () => ({ key: storageKey, value: hydratePrefs(storageKey) }),
  );
  const prefs = prefsState.value;
  const setPrefsRaw = useCallback((update: (previous: LocalPreferences) => LocalPreferences) => {
    if (isDesktopRuntime() && getIdentitySnapshot() !== identity) return;
    const accountId = isDesktopRuntime() ? getIdentitySnapshot().identity?.accountId ?? null : prefsAccountId;
    const expectedKey = prefsStorageKeyFor(accountId);
    setPrefsState((previous) => (!isDesktopRuntime() || getIdentitySnapshot() === identity)
      && previous.key === expectedKey && expectedKey === storageKey
      ? { key: previous.key, value: update(previous.value) } : previous);
  }, [storageKey, prefsAccountId, identity]);
  const ready = (isDesktopRuntime() ? identity.snapshotVersion >= 0 && identity.phase === "idle" : auth.status !== "checking") && prefsState.key === storageKey;

  // 账号切换（登录/登出/换号）：从新键重水合。
  useEffect(() => {
    setPrefsState((previous) =>
      previous.key === storageKey ? previous : { key: storageKey, value: hydratePrefs(storageKey) });
  }, [storageKey]);

  useEffect(() => {
    if (!ready || prefsState.key !== storageKey) return;
    if (isDesktopRuntime() && getIdentitySnapshot() !== identity) return;
    writePersisted(storageKey, prefsState.value);
  }, [prefsState, storageKey, ready, identity]);

  // 模型选择同步到服务端（后台任务按「工作区已选 → 全局默认」取用，见
  // model-runtime-sync.ts）：登记发布后按差异推送；只清除仍登记工作区的模型偏好。
  const modelSyncScope = identity.identity?.authSessionId ?? prefsAccountId;
  const lastSyncedModelsRef = useRef<SyncedModels | null>(null);
  useEffect(() => {
    if (!ready || !prefsAccountId) return;
    if (isDesktopRuntime() && getIdentitySnapshot() !== identity) return;
    const previous: SyncedModels = lastSyncedModelsRef.current?.scope === modelSyncScope
      ? lastSyncedModelsRef.current : { scope: modelSyncScope, workspaces: {}, defaultModel: null, registrations: null };
    const nextWorkspaces = Object.fromEntries(Object.entries(prefs.workspaceModelById)
      .filter(([workspaceId]) => registrations?.has(workspaceId)));
    for (const [workspaceId, model] of Object.entries(nextWorkspaces)) {
      const prev = previous.workspaces[workspaceId];
      if (prev?.providerID === model.providerID && prev?.modelID === model.modelID
        && previous.registrations?.get(workspaceId) === registrations?.get(workspaceId)) continue;
      syncWorkspaceRuntimeModel(workspaceId, model);
    }
    for (const workspaceId of Object.keys(previous.workspaces)) {
      if (!(workspaceId in nextWorkspaces) && registrations?.has(workspaceId)) syncWorkspaceRuntimeModel(workspaceId, null);
    }
    const prevDefault = previous.defaultModel;
    const nextDefault = prefs.defaultModel;
    if (prevDefault?.providerID !== nextDefault?.providerID || prevDefault?.modelID !== nextDefault?.modelID) {
      syncDefaultRuntimeModel(nextDefault);
    }
    lastSyncedModelsRef.current = { scope: modelSyncScope, registrations, workspaces: nextWorkspaces, defaultModel: nextDefault };
  }, [prefs.workspaceModelById, prefs.defaultModel, ready, prefsAccountId, modelSyncScope, identity, registrations]);

  const setPrefs = useCallback(
    (updater: (previous: LocalPreferences) => LocalPreferences) => {
      setPrefsRaw(updater);
    },
    [setPrefsRaw],
  );

  const value = useMemo<LocalContextValue>(
    () => ({ prefs, setPrefs, ready, hydratedAccountId: ready ? prefsAccountId : null, hydratedKey: prefsState.key }),
    [prefs, ready, setPrefs, prefsAccountId, prefsState.key],
  );

  return <LocalContext.Provider value={value}>{children}</LocalContext.Provider>;
}

export function useLocal(): LocalContextValue {
  const context = use(LocalContext);
  if (!context) {
    throw new Error("Local context is missing");
  }
  return context;
}
