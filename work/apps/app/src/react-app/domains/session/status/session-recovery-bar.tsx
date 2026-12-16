/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";
import { LoaderCircle } from "lucide-react";

import { t } from "../../../../i18n";
import { CircleAlertIcon } from "@/components/design-icons";
import { cn } from "@/lib/utils";
import {
  FAILURE_CARD_BUTTON,
  FAILURE_CARD_BUTTON_PRIMARY,
  FAILURE_CARD_BUTTON_SECONDARY,
  SessionFailureCardShell,
} from "@/react-app/domains/session/chat/session-failure-card-shell";
import {
  sessionRecoveryKey,
  useSessionRecoveryStore,
  type SessionRecoveryRecord,
} from "./session-recovery-store";

type RecoveryPresentation = {
  /** 短标题（卡片标题行）。 */
  titleKey: string;
  /** 说明行：次数 / 倒计时 / 处置建议。 */
  messageKey: string;
  params: Record<string, string | number>;
  spinning: boolean;
  canRetry: boolean;
  canStop: boolean;
  canEnd: boolean;
  canTerminateTool?: boolean;
};

/** 转圈图标也走统一卡的状态图标位（18px，颜色随卡片）。 */
function SpinningIcon({ className, size }: { className?: string; size?: number }) {
  return <LoaderCircle size={size} className={cn(className, "animate-spin")} />;
}

export function getSessionRecoveryPresentation(
  recovery: SessionRecoveryRecord,
  now: number,
): RecoveryPresentation | null {
  if (
    recovery.phase === "active"
    || recovery.phase === "reconnected"
    || recovery.phase === "policy-blocked"
    || recovery.phase === "stopped"
  ) return null;
  if (recovery.phase === "waiting") {
    return {
      titleKey: "session.recovery.title.waiting",
      messageKey: "session.recovery.waiting",
      params: {
        seconds: Math.max(0, Math.ceil(((recovery.nextRetryAt ?? now) - now) / 1_000)),
        attempt: recovery.nextAttempt,
        max: recovery.maxAttempts,
      },
      spinning: false,
      canRetry: true,
      canStop: true,
      canEnd: false,
    };
  }
  if (recovery.phase === "reconnecting") {
    return {
      titleKey: "session.recovery.title.reconnecting",
      messageKey: "session.recovery.reconnecting",
      params: { attempt: recovery.nextAttempt, max: recovery.maxAttempts },
      spinning: true,
      canRetry: false,
      canStop: true,
      canEnd: false,
    };
  }
  if (recovery.phase === "paused") {
    const titleKey = recovery.pauseReason === "permission"
      ? "session.recovery.title.paused_permission"
      : recovery.pauseReason === "question"
        ? "session.recovery.title.paused_question"
        : recovery.pauseReason === "tool"
          ? "session.recovery.title.paused_tool"
          : recovery.pauseReason === "interrupted"
            ? "errors.session.abort.interrupted.title"
            : "session.recovery.title.paused_active_run";
    return {
      titleKey,
      messageKey: recovery.pauseReason === "interrupted"
        ? "session.recovery.interrupted_detail"
        : "session.recovery.paused_hint",
      params: {},
      spinning: false,
      canRetry: false,
      canStop: false,
      // 权限/提问暂停时若卡片丢失会话会僵死，同样给出「结束运行」脱困出口。
      canEnd: recovery.pauseReason === "interrupted"
        || recovery.pauseReason === "permission"
        || recovery.pauseReason === "question",
      canTerminateTool: recovery.pauseReason === "tool",
    };
  }
  if (recovery.phase === "fatal") {
    const titleKey = recovery.errorCategory === "auth"
      ? "session.recovery.title.auth_required"
      : recovery.errorCategory === "invalid-model"
        ? "session.recovery.title.invalid_model"
        : recovery.errorCategory === "validation"
          ? "session.recovery.title.invalid_request"
          : "session.recovery.title.exhausted";
    return {
      titleKey,
      messageKey: recovery.errorCategory === "auth"
        ? "session.recovery.auth_required"
        : recovery.errorCategory === "invalid-model"
          ? "session.recovery.invalid_model"
          : recovery.errorCategory === "validation"
            ? "session.recovery.invalid_request"
            : "session.recovery.exhausted",
      params: { attempt: recovery.failedAttempts, max: recovery.maxAttempts },
      spinning: false,
      canRetry: recovery.errorCategory !== "auth"
        && recovery.errorCategory !== "invalid-model"
        && recovery.errorCategory !== "validation",
      canStop: false,
      canEnd: true,
    };
  }
  if (recovery.errorCategory === "run-stalled") {
    // run 级看门狗标记的「引擎无响应」：没有经历重试，不能复用「已尝试 N 次未连接」。
    return {
      titleKey: "session.recovery.title.stalled",
      messageKey: "session.recovery.stalled",
      params: {},
      spinning: false,
      canRetry: true,
      canStop: false,
      canEnd: true,
    };
  }
  return {
    titleKey: "session.recovery.title.exhausted",
    messageKey: "session.recovery.exhausted",
    params: { attempt: recovery.failedAttempts, max: recovery.maxAttempts },
    spinning: false,
    canRetry: true,
    canStop: false,
    canEnd: true,
  };
}

/**
 * 「执行已中断」恢复卡片：会话流里不再渲染（改由 SessionSurface 放到输入框上方）。
 * 与其它会话异常共用 `SessionFailureCardShell` 的几何与配色，提供继续与结束出口。
 */
export function SessionInterruptedCard(props: {
  onContinue: (text: string) => void | Promise<void>;
  continueDisabled: boolean;
  onEndRun: () => void | Promise<void>;
}) {
  const continuationText = t("session.failure.action.continue");
  return (
    <div className="mb-3" aria-live="polite" role="status">
      <SessionFailureCardShell
        Icon={CircleAlertIcon}
        title={t("errors.session.abort.interrupted.title")}
        stateLabel={t("session.failure.state.abort")}
        description={t("session.recovery.interrupted_detail")}
        actions={(
          <>
            <button
              type="button"
              className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_PRIMARY)}
              disabled={props.continueDisabled}
              onClick={() => { void props.onContinue(continuationText); }}
            >
              {continuationText}
            </button>
            <button
              type="button"
              className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
              onClick={() => { void props.onEndRun(); }}
            >
              {t("session.recovery.end_run")}
            </button>
          </>
        )}
      />
    </div>
  );
}

/**
 * 会话恢复状态条（重试中 / 已暂停 / 重试耗尽 / 引擎无响应）：20261028 起与异常卡
 * 共用同一张卡（标题区 56、说明区 54、按钮区 58、按钮 76×26 右对齐、同一套配色），
 * 位置由 SessionSurface 放在输入框上方。
 */
export function SessionRecoveryBar(props: {
  workspaceId: string;
  sessionId: string;
  onRetry: () => void | Promise<void>;
  onStop: () => void | Promise<boolean>;
  onEndRun: () => void | Promise<void>;
  onTerminateTool: () => void | Promise<void>;
}) {
  const key = sessionRecoveryKey(props.workspaceId, props.sessionId);
  const recovery = useSessionRecoveryStore((state) => state.records[key] ?? null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (recovery?.phase !== "waiting") return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [recovery?.phase, recovery?.nextRetryAt]);

  const presentation = useMemo(
    () => recovery ? getSessionRecoveryPresentation(recovery, now) : null,
    [now, recovery],
  );
  if (!recovery || !presentation) return null;
  const desktopOfflineRecovery = window.__MOBILEWORK_ELECTRON__?.meta?.platform === "windows"
    && recovery.errorCategory === "offline"
    && (recovery.phase === "waiting" || recovery.phase === "reconnecting");
  const spinning = desktopOfflineRecovery || presentation.spinning;
  const showActions = presentation.canRetry
    || presentation.canStop
    || presentation.canTerminateTool
    || presentation.canEnd;

  return (
    <div className="mb-3" aria-live="polite" role="status">
      <SessionFailureCardShell
        Icon={spinning ? SpinningIcon : CircleAlertIcon}
        title={desktopOfflineRecovery ? t("app.error_connection_lost") : t(presentation.titleKey)}
        description={t(presentation.messageKey, presentation.params)}
        actions={showActions ? (
          <>
            {presentation.canRetry ? (
              <button
                type="button"
                className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_PRIMARY)}
                onClick={() => { void props.onRetry(); }}
              >
                {t(recovery.phase === "waiting" ? "session.recovery.retry_now" : "session.recovery.retry_again")}
              </button>
            ) : null}
            {presentation.canStop ? (
              <button
                type="button"
                className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
                onClick={() => { void props.onStop(); }}
              >
                {t("session.recovery.stop")}
              </button>
            ) : null}
            {presentation.canTerminateTool ? (
              <button
                type="button"
                className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
                onClick={() => { void props.onTerminateTool(); }}
              >
                {t("session.recovery.terminate_tool")}
              </button>
            ) : null}
            {presentation.canEnd ? (
              <button
                type="button"
                className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
                onClick={() => { void props.onEndRun(); }}
              >
                {t("session.recovery.end_run")}
              </button>
            ) : null}
          </>
        ) : null}
      />
    </div>
  );
}
