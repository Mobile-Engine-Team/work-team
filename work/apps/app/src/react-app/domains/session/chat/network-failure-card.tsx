/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";

import { useOptionalMessageList } from "@/components/chat/message-list-provider";
import type { MobileWorkError } from "@/react-app/domains/shared/errors/mobilework-error";
import { createMobileWorkErrorReporter } from "@/react-app/domains/shared/errors/mobilework-error-diagnostics";
import type { SessionFailureAction } from "@openwork/types/session-failure";

import { presentationFailureRecord } from "../errors/session-failure";
import {
  dismissSessionFailureCard,
  sessionFailureCardKey,
} from "../status/session-failure-card-dismissal-store";
import { SessionFailureCard, SessionFailureText, type SessionFailureVariant } from "./session-failure-card";

type NetworkFailureCardProps = {
  error: MobileWorkError;
  /** 没有 MessageList 上下文时，「重新发送」退回宿主给的回调。 */
  onRefresh?: () => void;
  /** 历史轮次的同一条记录只留文字（单卡槽规则，见 `planSessionFailureSlot`）。 */
  variant?: SessionFailureVariant;
  /** 合成错误消息挂载的轮次：动作点下后按轮次收起卡片（单卡槽）。 */
  turnKey?: string | null;
};

/**
 * 会话无网终态（重试探测判定不可达 / 网络 gate）：与其它会话异常共用同一张卡
 * （SRS 4.2.6「异常卡片是唯一呈现载体」）。错误身份在卡片目录里是超时态，
 * 动作与按钮位置由目录给出（检测网络是主按钮、落在右下角，另有重新发送/上报/反馈）。
 * 旧实现是一张独立样式的白卡加文字链接，20261028 并入统一卡。
 */
export function NetworkFailureCard({ error, onRefresh, variant = "card", turnKey = null }: NetworkFailureCardProps) {
  const [reportError] = useState(createMobileWorkErrorReporter);
  const messageList = useOptionalMessageList();
  useEffect(() => reportError(error), [error, reportError]);

  const forwarded = messageList?.onFailureAction;
  const onAction = useMemo(() => {
    if (forwarded) return forwarded;
    if (!onRefresh) return undefined;
    return (action: SessionFailureAction) => {
      if (action === "resend") onRefresh();
    };
  }, [forwarded, onRefresh]);

  // 没有会话动作通道时（如子会话面板），只保留卡片自己就能完成的动作与「重新发送」，
  // 不渲染点了没反应的「检测网络」。
  const record = useMemo(() => {
    const base = presentationFailureRecord(error);
    if (forwarded || !onRefresh) return base;
    return {
      ...base,
      actions: base.actions.filter((action) => action === "resend" || action === "report" || action === "feedback"),
    };
  }, [error, forwarded, onRefresh]);

  if (variant === "text") return <SessionFailureText record={record} />;
  // 右上角关闭与普通异常卡同一条规则：收起卡片，原位留一行文字。
  const onDismiss = messageList
    ? () => dismissSessionFailureCard(messageList.workspaceId, messageList.sessionId, sessionFailureCardKey(turnKey))
    : undefined;
  return <SessionFailureCard record={record} onAction={onAction} turnKey={turnKey} onDismiss={onDismiss} />;
}
