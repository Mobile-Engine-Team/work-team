import { useCallback, useMemo, useRef, useState } from "react";

import type {
  ReloadReason,
  ReloadTrigger,
  ResetOpenworkMode,
} from "../../app/types";
import { relaunchDesktopApp, resetOpenworkState } from "../../app/lib/desktop";
import {
  addOpencodeCacheHint,
  isDesktopRuntime,
  safeStringify,
} from "../../app/utils";
import { t } from "../../i18n";
import type { EngineReloadOrigin, EngineReloadResult } from "./engine-reload";

/**
 * reload 尝试的结果处置:
 * - completed:引擎已 reload,清除 pending;
 * - await-retry:deferred(busy 排队)或 auto 来源的瞬态失败——保持 reloadPending、
 *   不置 reloadError,等 deferred runner / 新 reload 事件补做,不打扰用户;
 * - show-error:manual 来源的失败、或 auto 来源的确定性拒绝(rejected)——置
 *   reloadError,toast 回退为手动提示,变更不会被静默丢弃。
 */
export type ReloadOutcomeDecision = "completed" | "await-retry" | "show-error";

export function decideReloadOutcome(
  result: EngineReloadResult,
  origin: EngineReloadOrigin,
): ReloadOutcomeDecision {
  if (result.reloaded) return "completed";
  // coordinator 的 auto/manual 路径只走 defer/force,不会产生 cancelled(prompt 模式
  // 专属);防御性归类:用户主动取消永远不得呈现为失败,也不排队补做。
  if (result.cancelled) return "await-retry";
  if (result.deferred) return "await-retry";
  if (origin === "auto" && result.failure && result.failure !== "rejected") return "await-retry";
  return "show-error";
}

/**
 * auto 死循环守卫(epoch):一次 auto 尝试失败后,reloadBusy 翻转会重新触发 auto
 * effect;若没有守卫,同一批事件会被无限重试。仅当 markReloadRequired 刷新了
 * reloadLastTriggeredAt(即来了新事件)时才允许再次 auto 尝试。
 */
export function shouldAttemptAutoReload(
  reloadLastTriggeredAt: number | null,
  lastAutoAttemptAt: number | null,
): boolean {
  if (reloadLastTriggeredAt === null) return lastAutoAttemptAt === null;
  return lastAutoAttemptAt === null || reloadLastTriggeredAt > lastAutoAttemptAt;
}

export type ReloadState = {
  reloadPending: boolean;
  reloadReasons: ReloadReason[];
  reloadLastTriggeredAt: number | null;
  reloadTrigger: ReloadTrigger | null;
  reloadBusy: boolean;
  reloadError: string | null;
};

export type ResetState = {
  resetModalOpen: boolean;
  resetModalMode: ResetOpenworkMode;
  resetModalText: string;
  resetModalBusy: boolean;
};

export type SystemStateControls = {
  reload: ReloadState;
  reloadCopy: { title: string; body: string };
  markReloadRequired: (reason: ReloadReason, trigger?: ReloadTrigger) => void;
  clearReloadRequired: () => void;
  reloadWorkspaceEngine: (origin: EngineReloadOrigin) => Promise<void>;
  canReloadWorkspaceEngine: boolean;
  reset: ResetState;
  openResetModal: (mode: ResetOpenworkMode) => void;
  closeResetModal: () => void;
  setResetModalText: (value: string) => void;
  confirmReset: () => Promise<void>;
  setError: (message: string | null) => void;
};

function clearOpenworkLocalStorage(mode: ResetOpenworkMode) {
  if (typeof window === "undefined") return;
  try {
    if (mode === "all") {
      window.localStorage.clear();
      return;
    }
    const keys = Object.keys(window.localStorage);
    for (const key of keys) {
      if (/openwork/.test(key)) window.localStorage.removeItem(key);
    }
    window.localStorage.removeItem("openwork_mode_pref");
  } catch {
    // ignore
  }
}

type UseSystemStateOptions = {
  hasActiveRuns: () => boolean;
  reloadWorkspaceEngine?: (origin: EngineReloadOrigin) => Promise<EngineReloadResult>;
  canReloadWorkspaceEngine?: () => boolean;
  onReloadComplete?: () => void | Promise<void>;
  setError: (message: string | null) => void;
};

export function useSystemState(
  options: UseSystemStateOptions,
): SystemStateControls {
  const [reloadPending, setReloadPending] = useState(false);
  const [reloadReasons, setReloadReasons] = useState<ReloadReason[]>([]);
  const [reloadLastTriggeredAt, setReloadLastTriggeredAt] = useState<
    number | null
  >(null);
  const [reloadTrigger, setReloadTrigger] = useState<ReloadTrigger | null>(null);
  const [reloadBusy, setReloadBusy] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  // auto 尝试 epoch,见 shouldAttemptAutoReload 注释。
  const lastAutoAttemptAtRef = useRef<number | null>(null);

  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetModalMode, setResetModalMode] =
    useState<ResetOpenworkMode>("onboarding");
  const [resetModalText, setResetModalText] = useState("");
  const [resetModalBusy, setResetModalBusy] = useState(false);

  const markReloadRequired = useCallback(
    (reason: ReloadReason, trigger?: ReloadTrigger) => {
      setReloadPending(true);
      setReloadLastTriggeredAt(Date.now());
      setReloadReasons((current) =>
        current.includes(reason) ? current : [...current, reason],
      );
      setReloadTrigger(
        trigger ??
          ({
            type:
              reason === "plugins"
                ? "plugin"
                : reason === "skills"
                  ? "skill"
                  : reason === "agents"
                    ? "agent"
                    : reason === "commands"
                      ? "command"
                      : reason,
          } as ReloadTrigger),
      );
    },
    [],
  );

  const clearReloadRequired = useCallback(() => {
    setReloadPending(false);
    setReloadReasons([]);
    setReloadTrigger(null);
    setReloadError(null);
  }, []);

  const reloadCopy = useMemo(() => {
    const title = t("system.reload_required");
    const bodyKey =
      reloadReasons.length === 1 && reloadReasons[0] === "plugins"
        ? "system.reload_body_plugins"
        : reloadReasons.length === 1 && reloadReasons[0] === "skills"
          ? "system.reload_body_skills"
          : reloadReasons.length === 1 && reloadReasons[0] === "agents"
            ? "system.reload_body_agents"
            : reloadReasons.length === 1 && reloadReasons[0] === "commands"
              ? "system.reload_body_commands"
              : reloadReasons.length === 1 && reloadReasons[0] === "config"
                ? "system.reload_body_config"
                : reloadReasons.length === 1 && reloadReasons[0] === "mcp"
                  ? "system.reload_body_mcp"
                  : reloadReasons.length > 0
                    ? "system.reload_body_mixed"
                    : "system.reload_body_default";
    return { title, body: t(bodyKey) };
  }, [reloadReasons]);

  const canReloadWorkspaceEngine =
    !reloadBusy && options.canReloadWorkspaceEngine?.() !== false;

  const reloadWorkspaceEngine = useCallback(async (origin: EngineReloadOrigin) => {
    if (reloadBusy) return;
    if (
      origin === "auto"
      && !shouldAttemptAutoReload(reloadLastTriggeredAt, lastAutoAttemptAtRef.current)
    ) {
      return;
    }
    if (options.canReloadWorkspaceEngine?.() === false) {
      if (origin === "manual") {
        setReloadError(t("system.reload_unavailable"));
      }
      return;
    }
    setReloadBusy(true);
    setReloadError(null);
    options.setError(null);
    try {
      const result = options.reloadWorkspaceEngine
        ? await options.reloadWorkspaceEngine(origin)
        : { reloaded: false, deferred: false, cancelled: false, failure: "unavailable" as const };
      // 记录 auto 尝试 epoch:无论结果如何都消耗本次事件的 epoch。deferred 说明
      // 已排入 deferred 队列,由 startDeferredReloadRunner 在 idle 跳变时补做;
      // 若不消耗 epoch,reloadBusy 翻转会重新触发 auto effect,对同一批事件空转。
      if (origin === "auto") {
        lastAutoAttemptAtRef.current = reloadLastTriggeredAt ?? Date.now();
      }
      const decision = decideReloadOutcome(result, origin);
      if (decision === "completed") {
        await options.onReloadComplete?.();
        clearReloadRequired();
        return;
      }
      if (decision === "await-retry") {
        return;
      }
      setReloadError(result.message || t("system.reload_failed"));
    } catch (error) {
      const message = error instanceof Error ? error.message : safeStringify(error);
      setReloadError(message || t("system.reload_failed"));
    } finally {
      setReloadBusy(false);
    }
  }, [clearReloadRequired, options, reloadBusy, reloadLastTriggeredAt]);

  const openResetModal = useCallback(
    (mode: ResetOpenworkMode) => {
      if (options.hasActiveRuns()) {
        options.setError(t("system.stop_active_runs_before_reset"));
        return;
      }
      options.setError(null);
      setResetModalMode(mode);
      setResetModalText("");
      setResetModalOpen(true);
    },
    [options],
  );

  const closeResetModal = useCallback(() => {
    if (resetModalBusy) return;
    setResetModalOpen(false);
  }, [resetModalBusy]);

  const confirmReset = useCallback(async () => {
    if (resetModalBusy) return;
    if (options.hasActiveRuns()) {
      options.setError(t("system.stop_active_runs_before_reset"));
      return;
    }
    if (resetModalText.trim().toUpperCase() !== "RESET") return;

    setResetModalBusy(true);
    options.setError(null);

    try {
      if (isDesktopRuntime()) {
        await resetOpenworkState(resetModalMode);
      }
      clearOpenworkLocalStorage(resetModalMode);
      if (isDesktopRuntime()) {
        await relaunchDesktopApp();
      } else {
        window.location.reload();
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : safeStringify(error);
      options.setError(addOpencodeCacheHint(message));
      setResetModalBusy(false);
    }
  }, [options, resetModalBusy, resetModalMode, resetModalText]);

  return useMemo<SystemStateControls>(
    () => ({
      reload: {
        reloadPending,
        reloadReasons,
        reloadLastTriggeredAt,
        reloadTrigger,
        reloadBusy,
        reloadError,
      },
      reloadCopy,
      markReloadRequired,
      clearReloadRequired,
      reloadWorkspaceEngine,
      canReloadWorkspaceEngine,
      reset: {
        resetModalOpen,
        resetModalMode,
        resetModalText,
        resetModalBusy,
      },
      openResetModal,
      closeResetModal,
      setResetModalText,
      confirmReset,
      setError: options.setError,
    }),
    [
      clearReloadRequired,
      closeResetModal,
      confirmReset,
      markReloadRequired,
      openResetModal,
      options.setError,
      reloadCopy,
      reloadBusy,
      reloadWorkspaceEngine,
      canReloadWorkspaceEngine,
      reloadError,
      reloadLastTriggeredAt,
      reloadPending,
      reloadReasons,
      reloadTrigger,
      resetModalBusy,
      resetModalMode,
      resetModalOpen,
      resetModalText,
    ],
  );
}
