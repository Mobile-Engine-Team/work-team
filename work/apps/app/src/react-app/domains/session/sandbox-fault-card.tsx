/** @jsxImportSource react */
import { CircleAlertIcon } from "@/components/design-icons";
import { t } from "@/i18n";
import { isHelpFeedbackEntryEnabled } from "@/react-app/kernel/mock-flags";
import { cn } from "@/lib/utils";

import {
  FAILURE_CARD_BUTTON,
  FAILURE_CARD_BUTTON_SECONDARY,
  SessionFailureCardShell,
} from "./chat/session-failure-card-shell";

/**
 * 会话内沙箱异常提示卡（SRS 4.4）。20261028 起与其它会话异常共用
 * `SessionFailureCardShell`：标题区 56、说明区 54、按钮区 58、按钮 76×26 右对齐、
 * 同一套警告配色；位置也移到输入框上方。「关闭沙箱」是危险动作，保留错误红的描边与文字。
 * 动作与显隐由 SandboxProvider / 会话表面注入；异常清空或连接恢复后随状态消失。
 */
export function SandboxFaultCard(props: {
  /** 已定稿正文（服务诊断或产品兜底，口径见 domains/shared/sandbox-status）。 */
  message: string;
  onDismiss: () => void;
  /** 提交反馈：打开门户工单页。 */
  onOpenFeedback: () => void;
  /** 一键上报：打开意见箱上报弹窗（带本会话日志）。 */
  onReport: () => void;
  /** 关闭沙箱：唤起二次确认，确认后写 enabled=false（重启生效）。 */
  onDisable: () => void;
}) {
  return (
    <div className="mb-3">
      <SessionFailureCardShell
        Icon={CircleAlertIcon}
        title={t("sandbox.fault.title")}
        stateLabel={t("session.failure.state.failure")}
        description={props.message}
        onDismiss={props.onDismiss}
        actions={(
          <>
            {isHelpFeedbackEntryEnabled() ? (
              <button
                type="button"
                className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
                onClick={props.onOpenFeedback}
              >
                {t("sandbox.fault.feedback")}
              </button>
            ) : null}
            <button
              type="button"
              className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
              onClick={props.onReport}
            >
              {t("sandbox.fault.report")}
            </button>
            <button
              type="button"
              className={cn(
                FAILURE_CARD_BUTTON,
                "border border-[var(--mw-error)] bg-[var(--mw-surface)] text-[var(--mw-error)] hover:bg-[var(--mw-error-surface)]",
              )}
              onClick={props.onDisable}
            >
              {t("sandbox.fault.disable")}
            </button>
          </>
        )}
      />
    </div>
  );
}
