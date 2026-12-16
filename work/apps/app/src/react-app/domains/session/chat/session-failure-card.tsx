/** @jsxImportSource react */
import { useState, type ComponentType } from "react";
import { Check, Copy } from "lucide-react";

import { useOptionalMessageList } from "@/components/chat/message-list-provider";
import { CircleAlertIcon } from "@/components/design-icons";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { openIssueFeedbackReport } from "@/react-app/domains/settings/mobilework/components/issue-feedback-host";
import { openHelpFeedback } from "@/react-app/domains/settings/mobilework/lib/portal-links";
import { buildReportPrefill } from "@/react-app/domains/shared/errors/mobilework-error-diagnostics";
import type { SessionFailureAction } from "@openwork/types/session-failure";

import {
  failurePrimaryAction,
  failureSecondaryActions,
  dismissesFailureCardOnClick,
  sessionFailureExceptionContext,
  type SessionFailureRecord,
} from "../errors/session-failure";
import {
  dismissSessionFailureCard,
  sessionFailureCardKey,
} from "../status/session-failure-card-dismissal-store";
import {
  FAILURE_CARD_BUTTON,
  FAILURE_CARD_BUTTON_PRIMARY,
  FAILURE_CARD_BUTTON_SECONDARY,
  SessionFailureCardShell,
} from "./session-failure-card-shell";

type SessionFailureCardProps = {
  record: SessionFailureRecord;
  /** 重新发送 / 继续执行 / 切换模型 / 检测网络 / 开启完全访问权限。
   *  `anchor` 是触发按钮：切换模型的浮层贴着它弹出。
   *  `cardKey` 是这条失败在「已处理」标记里的键：切换模型选中后由宿主按它收起卡片。 */
  onAction?: (action: SessionFailureAction, anchor?: HTMLElement | null, cardKey?: string) => void;
  /** 本轮仍在执行：动作按钮不可用，避免同一张历史卡再触发一次发送。 */
  actionsDisabled?: boolean;
  onDismiss?: () => void;
  /** 上报绑定会话；缺省时从 MessageList context 取。 */
  session?: { workspaceId: string; sessionId: string } | null;
  /** 合成错误消息挂载的轮次；缺省时上报片段退回会话 id。 */
  turnKey?: string | null;
  className?: string;
};

/**
 * 同一条失败记录的两种形态：卡（最新一次失败，占输入框上方的卡位）与
 * 一行文字（历史轮次）。判定见 `planSessionFailureSlot`。
 */
export type SessionFailureVariant = "card" | "text";

const ACTION_LABELS: Record<SessionFailureAction, string> = {
  resend: "session.failure.action.resend",
  continue: "session.failure.action.continue",
  "change-model": "session.failure.action.change_model",
  "network-check": "session.failure.action.network_check",
  report: "session.failure.action.report",
  feedback: "session.failure.action.feedback",
  "enable-full-access": "session.failure.action.enable_full_access",
};

type StateIcon = ComponentType<{ className?: string; size?: number }>;

/**
 * 三态统一使用高保的 `basic/error-circle`（18px 描边圆 + 实心叹号，`#F8B02D`）：
 * 高保只画了这一种状态图标（连超时卡也用叹号），状态靠右侧「失败 / 超时 / 中止」
 * 文字区分，不再自造时钟 / 停止图标（20261109 修正）。
 */
const STATE_META: Record<SessionFailureRecord["state"], { Icon: StateIcon; labelKey: string }> = {
  abort: { Icon: CircleAlertIcon, labelKey: "session.failure.state.abort" },
  failure: { Icon: CircleAlertIcon, labelKey: "session.failure.state.failure" },
  timeout: { Icon: CircleAlertIcon, labelKey: "session.failure.state.timeout" },
};

/**
 * 会话异常唯一的**可操作**载体（SRS v1.1 4.2.6，高保真 mobile11.03 `354:45716`）。
 * 四段固定：状态标识（图标 + 文字）+ 标题 + 说明 + 折叠的错误码/追踪编号 + 操作区。
 * 视觉几何由 `SessionFailureCardShell` 承担；按钮集合来自卡片目录（逐身份对齐 SRS
 * 4.2.2/4.2.4/4.2.5），主按钮是第一个非上报/反馈动作、渲在按钮区最右。
 * 同一条记录在历史轮次只渲染文字形态（`SessionFailureText`）。
 */
export function SessionFailureCard({
  record,
  onAction,
  actionsDisabled = false,
  onDismiss,
  session,
  turnKey = null,
  className,
}: SessionFailureCardProps) {
  const [copied, setCopied] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const messageList = useOptionalMessageList();
  const reportSession = session
    ?? (messageList ? { workspaceId: messageList.workspaceId, sessionId: messageList.sessionId } : null);
  const meta = STATE_META[record.state];
  const primary = failurePrimaryAction(record);
  const secondary = failureSecondaryActions(record);

  const copy = () => {
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(record.diagnostic).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    }).catch(() => undefined);
  };

  const renderAction = (action: SessionFailureAction) => {
    const label = t(ACTION_LABELS[action]);
    if (action === "report") {
      return (
        <button
          key={action}
          type="button"
          className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
          onClick={() => openIssueFeedbackReport({
            // 正文走可读短句：意见箱正文上限 150 字，诊断 JSON 会被截成半截；
            // 完整诊断仍由「复制诊断信息」与上报包里的现场片段承担。
            defaultContent: buildReportPrefill(record),
            session: reportSession,
            exceptionContext: sessionFailureExceptionContext({ record, session: reportSession, turnKey }),
          })}
        >
          {label}
        </button>
      );
    }
    if (action === "feedback") {
      return (
        <button
          key={action}
          type="button"
          className={cn(FAILURE_CARD_BUTTON, FAILURE_CARD_BUTTON_SECONDARY)}
          onClick={() => void openHelpFeedback(() => {
            toast.error(t("mw_settings.common.open_link_failed"));
          })}
        >
          {label}
        </button>
      );
    }
    if (!onAction) return null;
    return (
      <button
        key={action}
        type="button"
        disabled={actionsDisabled}
        className={cn(FAILURE_CARD_BUTTON, action === primary ? FAILURE_CARD_BUTTON_PRIMARY : FAILURE_CARD_BUTTON_SECONDARY)}
        onClick={(event) => {
          // 点下就在执行的动作（重新发送/继续执行）：卡片立即收起，错误降为原位一行文字。
          // 切换模型要等用户真的选了模型才收起；上报/反馈/检测网络/开启权限不改变失败本身，卡片留着。
          const cardKey = sessionFailureCardKey(turnKey);
          if (dismissesFailureCardOnClick(action) && reportSession) {
            dismissSessionFailureCard(reportSession.workspaceId, reportSession.sessionId, cardKey);
          }
          // 把键一起交给宿主：切换模型选中模型时要按同一条失败收起，不能笼统收起整页。
          onAction(action, event.currentTarget, cardKey);
        }}
      >
        {label}
      </button>
    );
  };

  return (
    <SessionFailureCardShell
      Icon={meta.Icon}
      title={record.title}
      stateLabel={t(meta.labelKey)}
      description={record.description}
      code={record.code}
      onDismiss={onDismiss}
      className={className}
      dataAttributes={{
        "data-error-code": record.code ?? undefined,
        "data-failure-state": record.state,
        "data-failure-identity": record.identity,
      }}
      footerLeft={(
        <button
          type="button"
          aria-expanded={detailsOpen}
          className="text-xs leading-5 text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-1)]"
          onClick={() => setDetailsOpen((open) => !open)}
        >
          {detailsOpen ? t("session.failure.details.hide") : t("session.failure.details.view")}
        </button>
      )}
      details={detailsOpen ? (
        <div className="space-y-1 px-6 pb-2 text-xs leading-5 text-[var(--mw-gray-3)]">
          {record.code ? (
            <p>
              {t("session.failure.details.code")}：{record.code}
            </p>
          ) : null}
          {record.traceId ? (
            <p className="break-all">
              {t("session.failure.details.trace_id")}：{record.traceId}
            </p>
          ) : null}
          <button
            type="button"
            className="inline-flex items-center gap-1 text-[var(--mw-brand)] hover:underline"
            onClick={copy}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? t("session.failure.details.copied") : t("session.failure.details.copy")}
          </button>
        </div>
      ) : null}
      actions={(
        <>
          {secondary.map(renderAction)}
          {primary ? renderAction(primary) : null}
        </>
      )}
    />
  );
}

type SessionFailureTextProps = {
  record: SessionFailureRecord;
  className?: string;
};

/**
 * 历史轮次的异常记录：与卡片同一份 record 的文字形态。
 * 单卡槽规则见 `planSessionFailureSlot`——只有最新一次失败占用输入框上方的卡位，
 * 更早的轮次在各自位置留一行可检索的说明，不带图标、边框、按钮与上报入口。
 * 只展示标题与说明，不展示错误码（产品 20261103 确认）。
 * 说明可以为空（用户主动取消没有说明），此时只显示标题，不留空冒号。
 */
export function SessionFailureText({ record, className }: SessionFailureTextProps) {
  return (
    <p
      className={cn("w-full whitespace-pre-wrap text-xs leading-5 text-[var(--mw-gray-3)]", className)}
      data-failure-text="true"
    >
      {record.description.trim() ? `${record.title}：${record.description}` : record.title}
    </p>
  );
}
