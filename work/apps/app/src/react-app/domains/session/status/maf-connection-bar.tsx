/** @jsxImportSource react */
import { useState } from "react";
import { LoaderCircle } from "lucide-react";

import { CircleAlertIcon } from "@/components/design-icons";
import { t } from "../../../../i18n";
import { cn } from "@/lib/utils";
import {
  FAILURE_CARD_BUTTON,
  FAILURE_CARD_BUTTON_PRIMARY,
  FAILURE_CARD_BUTTON_SECONDARY,
  SessionFailureCardShell,
} from "../chat/session-failure-card-shell";
import {
  mafConnectionKey,
  useMafConnectionStore,
  type MafConnectionPhase,
} from "../maf/maf-connection-store";

interface Presentation {
  /** 卡片标题（短句）。 */
  titleKey: string;
  /** 说明行；空串时卡片不渲染说明区（例如纯「正在重连」状态）。 */
  messageKey: string;
  spinning: boolean;
  canReconnect: boolean;
  canDisableCheck: boolean;
  canEndTask: boolean;
}

function SpinningIcon({ className, size }: { className?: string; size?: number }) {
  return <LoaderCircle size={size} className={cn(className, "animate-spin")} />;
}

/** 三个阶段各自提供哪些出路。导出以便单测，不必渲染整棵树。 */
export function getMafConnectionPresentation(phase: MafConnectionPhase): Presentation {
  if (phase === "reconnecting") {
    return {
      titleKey: "maf.conn_reconnecting",
      messageKey: "",
      spinning: true,
      canReconnect: false,
      canDisableCheck: false,
      canEndTask: false,
    };
  }
  if (phase === "failed") {
    // 重连过一次仍不通：这时才把「关闭校验」这个降级选项摆出来。
    return {
      titleKey: "maf.conn_failed_title",
      messageKey: "maf.conn_failed",
      spinning: false,
      canReconnect: false,
      canDisableCheck: true,
      canEndTask: true,
    };
  }
  return {
    titleKey: "maf.conn_timeout_title",
    messageKey: "maf.conn_timeout",
    spinning: false,
    canReconnect: true,
    canDisableCheck: false,
    canEndTask: true,
  };
}

/**
 * MAF（安全校验服务）不可用时的会话异常卡：20261028 起与其它异常共用
 * `SessionFailureCardShell`（标题区 56、说明区 54、按钮区 58、按钮 76×26 右对齐、
 * 同一套配色），位置在输入框上方。「关闭校验」不走弹窗，而是在同一张卡内切换成
 * 二次确认文案（确定 / 结束本次对话），确认后才真正撤掉防护。
 */
export function MafConnectionBar(props: {
  workspaceId: string;
  sessionId: string;
  onReconnect: () => void | Promise<void>;
  onDisableCheck: () => void;
  onEndTask: () => void | Promise<void>;
}) {
  const key = mafConnectionKey(props.workspaceId, props.sessionId);
  const phase = useMafConnectionStore((state) => state.phases[key] ?? null);
  const [confirming, setConfirming] = useState(false);

  if (!phase) return null;
  const presentation = getMafConnectionPresentation(phase);
  const title = confirming ? t("maf.conn_disable_title") : t(presentation.titleKey);
  const description = confirming ? t("maf.conn_disable_description") : t(presentation.messageKey);

  return (
    <div className="mb-3" aria-live="polite" role="status">
      <SessionFailureCardShell
        Icon={presentation.spinning ? SpinningIcon : CircleAlertIcon}
        title={title}
        description={description}
        actions={presentation.spinning ? null : (
          confirming ? (
            <>
              <button
                type="button"
                className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_PRIMARY)}
                onClick={() => {
                  setConfirming(false);
                  props.onDisableCheck();
                }}
              >
                {t("maf.conn_confirm_ok")}
              </button>
              <button
                type="button"
                className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
                onClick={() => { void props.onEndTask(); }}
              >
                {t("maf.conn_end_chat")}
              </button>
            </>
          ) : (
            <>
              {presentation.canReconnect ? (
                <button
                  type="button"
                  className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_PRIMARY)}
                  onClick={() => { void props.onReconnect(); }}
                >
                  {t("maf.conn_reconnect")}
                </button>
              ) : null}
              {presentation.canDisableCheck ? (
                <button
                  type="button"
                  className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_PRIMARY)}
                  onClick={() => setConfirming(true)}
                >
                  {t("maf.conn_disable_check")}
                </button>
              ) : null}
              {presentation.canEndTask ? (
                <button
                  type="button"
                  className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
                  onClick={() => { void props.onEndTask(); }}
                >
                  {t(presentation.canDisableCheck ? "maf.conn_end_chat" : "maf.conn_end_task")}
                </button>
              ) : null}
            </>
          )
        )}
      />
    </div>
  );
}
