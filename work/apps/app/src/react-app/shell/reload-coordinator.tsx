/** @jsxImportSource react */
import {
  createContext,
  useCallback,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { toast } from "@/components/ui/sonner";

import type { ReloadReason, ReloadTrigger } from "@/app/types";
import { t } from "@/i18n";
import type { EngineReloadOrigin, EngineReloadResult } from "@/react-app/kernel/engine-reload";
import { useSystemState } from "@/react-app/kernel/system-state";
import { markPendingConfigItemFromTrigger, usePendingConfigItemsStore } from "@/react-app/domains/shared/pending-config-items-store";
import { isAutoReloadEnabled } from "@/react-app/kernel/mock-flags";

const RELOAD_TOAST_ID = "openwork-reload-required";

function describeTrigger(
  description: string,
  trigger: ReloadTrigger | null,
): string {
  if (!trigger) {
    return description;
  }

  const verb =
    trigger.action === "removed"
      ? "was removed"
      : trigger.action === "added"
        ? "was added"
        : trigger. action === "updated"
          ? "was updated"
          : "changed";

  if (trigger.type === "skill") {
    return trigger.name
      ? `Skill '${trigger.name}' ${verb}. Reload to use it.`
      : "Skills changed. Reload to apply.";
  }
  if (trigger.type === "plugin") {
    return trigger.name
      ? `Plugin '${trigger.name}' ${verb}. Reload to activate.`
      : "Plugins changed. Reload to apply.";
  }
  if (trigger.type === "mcp") {
    return trigger.name
      ? `MCP '${trigger.name}' ${verb}. Reload to connect.`
      : "MCP config changed. Reload to apply.";
  }
  if (trigger.type === "config") {
    return trigger.name
      ? `Config '${trigger.name}' ${verb}. Reload to apply.`
      : "Config changed. Reload to apply.";
  }
  if (trigger.type === "agent") {
    return trigger.name
      ? `Agent '${trigger.name}' ${verb}. Reload to use it.`
      : "Agents changed. Reload to apply.";
  }
  if (trigger.type === "command") {
    return trigger.name
      ? `Command '${trigger.name}' ${verb}. Reload to use it.`
      : "Commands changed. Reload to apply.";
  }
  return "Config changed. Reload to apply.";
}

type ReloadSession = { id: string; title: string };

export type WorkspaceReloadControls = {
  canReloadWorkspaceEngine: () => boolean;
  reloadWorkspaceEngine: (origin: EngineReloadOrigin) => Promise<EngineReloadResult>;
  activeSessions?: () => ReloadSession[];
  stopSession?: (sessionId: string) => void | Promise<void>;
};

type ReloadCoordinatorContextValue = {
  markReloadRequired: (reason: ReloadReason, trigger?: ReloadTrigger) => void;
  clearReloadRequired: () => void;
  reloadWorkspaceEngine: (origin: EngineReloadOrigin) => Promise<void>;
  canReloadWorkspaceEngine: boolean;
  reloadPending: boolean;
  registerWorkspaceReloadControls: (controls: WorkspaceReloadControls | null) => () => void;
};

export const orgOnboardingVisibilityEvent = "openwork-org-onboarding-visibility";

const ReloadCoordinatorContext = createContext<ReloadCoordinatorContextValue | null>(null);

export function ReloadCoordinatorProvider({ children }: { children: ReactNode }) {
  const controlsRef = useRef<WorkspaceReloadControls | null>(null);
  const [activeSessions, setActiveSessions] = useState<ReloadSession[]>([]);
  const [orgOnboardingVisible, setOrgOnboardingVisible] = useState(false);

  const registerWorkspaceReloadControls = useCallback((controls: WorkspaceReloadControls | null) => {
    controlsRef.current = controls;
    setActiveSessions(controls?.activeSessions?.() ?? []);
    return () => {
      if (controlsRef.current === controls) {
        controlsRef.current = null;
        setActiveSessions([]);
      }
    };
  }, []);

  const hasActiveRuns = useCallback(() => activeSessions.length > 0, [activeSessions.length]);
  const canReloadWorkspaceEngine = useCallback(
    () => controlsRef.current?.canReloadWorkspaceEngine() === true,
    [],
  );
  const reloadWorkspaceEngine = useCallback(async (origin: EngineReloadOrigin) => {
    const controls = controlsRef.current;
    if (!controls?.reloadWorkspaceEngine) {
      return { reloaded: false, deferred: false, cancelled: false, failure: "unavailable" } satisfies EngineReloadResult;
    }
    return controls.reloadWorkspaceEngine(origin);
  }, []);
  const ignoreError = useCallback(() => {}, []);

  const systemStateOptions = useMemo(
    () => ({
      hasActiveRuns,
      canReloadWorkspaceEngine,
      reloadWorkspaceEngine,
      setError: ignoreError,
    }),
    [canReloadWorkspaceEngine, hasActiveRuns, ignoreError, reloadWorkspaceEngine],
  );

  const systemState = useSystemState(systemStateOptions);

  // 全部「有改动但引擎还没拾取」的来源都经这里（服务端 reload 事件、MCP/插件/连接器保存、
  // 配置写入…），所以按项台账也在这里写：列表项据此显示「未生效」徽标，一次重载清空全部，
  // 不按原因分片。技能的未生效状态不在这里——它由服务端 `pendingSkillIds` 精确给出。
  const markReloadRequired = useCallback(
    (reason: ReloadReason, trigger?: ReloadTrigger) => {
      systemState.markReloadRequired(reason, trigger);
      markPendingConfigItemFromTrigger({ reason, trigger });
    },
    [systemState.markReloadRequired],
  );

  useEffect(() => {
    const update = (event: Event) => {
      setOrgOnboardingVisible(Boolean((event as CustomEvent<{ visible?: boolean }>).detail?.visible));
    };

    window.addEventListener(orgOnboardingVisibilityEvent, update);

    return () => {
      window.removeEventListener(orgOnboardingVisibilityEvent, update);
    };
  }, []);

  const reloadOpen =
    systemState.reload.reloadPending &&
    activeSessions.length === 0 &&
    !orgOnboardingVisible;

  // Auto-reload: when a reload becomes pending and the workspace is idle, apply it
  // automatically (no manual "立即重新加载" click). The engine has no config
  // hot-reload, so this is what makes MCP/plugin/config changes take effect.
  // Respects the active-session gate (reloadOpen already requires 0 active
  // sessions). Auto 来源的瞬态失败(transport/timeout/unavailable)不置
  // reloadError——保持 pending 静默等 deferred runner / 新事件补做;只有确定性
  // 失败才落到 toast 手动提示,所以变更不会被静默丢弃。Disable with
  // VITE_MOBILEWORK_AUTO_RELOAD=0.
  const autoReload = isAutoReloadEnabled();
  useEffect(() => {
    if (!autoReload) return;
    if (!reloadOpen) return;
    if (!systemState.canReloadWorkspaceEngine) return;
    if (systemState.reload.reloadBusy) return;
    if (systemState.reload.reloadError) return; // failed once → leave the toast up
    void systemState.reloadWorkspaceEngine("auto");
  }, [
    autoReload,
    reloadOpen,
    systemState.canReloadWorkspaceEngine,
    systemState.reload.reloadBusy,
    systemState.reload.reloadError,
    systemState.reloadWorkspaceEngine,
  ]);

  useEffect(() => {
    // With auto-reload on, suppress the toast unless the auto-reload FAILED
    // (reloadError set) — then fall back to the manual prompt.
    if (!reloadOpen || (autoReload && !systemState.reload.reloadError)) {
      toast.dismiss(RELOAD_TOAST_ID);

      return;
    }

    // 所有待生效项（技能之外的 MCP/插件/专家/连接器…）：一次重载全部生效，所以在提示里
    // 一次说清「有哪些项还没生效」，而不是只说触发的那一个（按项徽标见 pending-config-items-store）。
    const pendingItems = usePendingConfigItemsStore.getState().items;
    // 同一项可能有多个身份（显示名 / slug / 资产 id / 文件名）被同时标记，展示去重。
    const pendingNames = Array.from(
      new Set(pendingItems.map((item) => item.slice(item.indexOf(":") + 1))),
    );
    const pendingSummary = pendingNames.length
      ? `\n${t("system.reload_pending_items", {
          count: pendingNames.length,
          items: pendingNames.join("、"),
        })}`
      : "";
    const options = {
      id: RELOAD_TOAST_ID,
      description:
        (systemState.reload.reloadError ??
          describeTrigger(systemState.reloadCopy.body, systemState.reload.reloadTrigger)) + pendingSummary,
      duration: Infinity,
      action: systemState.canReloadWorkspaceEngine
        ? {
            label: t("app.reload_now"),
            onClick: () => void systemState.reloadWorkspaceEngine("manual"),
          }
        : undefined,
      cancel: {
        label: t("app.reload_later"),
        onClick: () => systemState.clearReloadRequired(),
      },
    };

    if (systemState.reload.reloadError) {
      toast.error(systemState.reloadCopy.title, options);
    } else {
      toast(systemState.reloadCopy.title, options);
    }
  }, [
    autoReload,
    reloadOpen,
    systemState.reload,
    systemState.reloadCopy,
    systemState.canReloadWorkspaceEngine,
    systemState.reloadWorkspaceEngine,
    systemState.clearReloadRequired,
  ]);

  const value = useMemo<ReloadCoordinatorContextValue>(
    () => ({
      markReloadRequired,
      clearReloadRequired: systemState.clearReloadRequired,
      reloadWorkspaceEngine: systemState.reloadWorkspaceEngine,
      canReloadWorkspaceEngine: systemState.canReloadWorkspaceEngine,
      reloadPending: systemState.reload.reloadPending,
      registerWorkspaceReloadControls,
    }),
    [
      registerWorkspaceReloadControls,
      systemState.canReloadWorkspaceEngine,
      systemState.clearReloadRequired,
      systemState.reload.reloadPending,
      systemState.reloadWorkspaceEngine,
      markReloadRequired,
    ],
  );

  return (
    <ReloadCoordinatorContext.Provider value={value}>
      {children}
    </ReloadCoordinatorContext.Provider>
  );
}

export function useReloadCoordinator(): ReloadCoordinatorContextValue {
  const value = use(ReloadCoordinatorContext);
  if (!value) {
    throw new Error("useReloadCoordinator must be used inside <ReloadCoordinatorProvider>");
  }
  return value;
}
