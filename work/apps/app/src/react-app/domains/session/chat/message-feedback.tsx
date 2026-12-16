/** @jsxImportSource react */

import { useCallback, useEffect, useId, useState } from "react";

import { MessageAction } from "@/components/ui/message";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { StaffApiError } from "@/react-app/domains/staff/staff-http";

import feedbackMascotUrl from "./assets/feedback-mascot.png";
import {
  buildDislikeParams,
  buildLikeParam,
  reportConversationEvaluate,
  UNSATISFIED_CODES,
  UNSATISFIED_OTHER_CODE,
  type UnsatisfiedCode,
} from "./conversation-evaluate-api";
import {
  MESSAGE_ACTION_HIT_CLASS,
  MessageActionDislikeFilledIcon,
  MessageActionDislikeIcon,
  MessageActionLikeFilledIcon,
  MessageActionLikeIcon,
  MessageFeedbackCloseIcon,
} from "./message-action-icons";
import {
  shouldSkipRepeatLike,
  type MessageReaction,
} from "./message-feedback-policy";

/** 点踩原因 = 接口 unsatisfiedCodeList 枚举（SSOT）。 */
export const MESSAGE_DISLIKE_REASON_IDS = UNSATISFIED_CODES;

export type MessageDislikeReasonId = UnsatisfiedCode;

export const MESSAGE_DISLIKE_OTHER_ID = UNSATISFIED_OTHER_CODE;

/** 其他问题反馈原因上限（产品需求 200；接口上限 2000）。 */
export const MESSAGE_DISLIKE_DETAIL_MAX = 200;

const REASON_LABEL_KEY: Record<MessageDislikeReasonId, string> = {
  wrong_result: "session.feedback.reason_wrong_result",
  misunderstood: "session.feedback.reason_misunderstood",
  too_slow: "session.feedback.reason_too_slow",
  failed_midway: "session.feedback.reason_failed_midway",
  wrong_tool: "session.feedback.reason_wrong_tool",
  need_rework: "session.feedback.reason_need_rework",
  other: "session.feedback.reason_other",
};

export type { MessageReaction };

type MessageDislikeFeedbackDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  submitting?: boolean;
  onSubmit: (payload: { reasons: MessageDislikeReasonId[]; detail: string }) => void;
};

/**
 * 点踩反馈弹窗（MasterGo 946:43837）：410×、浅黄渐变顶、右上吉祥物、
 * 多选标签 +「其他问题」展开输入；提交后由调用方上报 evaluate 接口。
 */
export function MessageDislikeFeedbackDialog(props: MessageDislikeFeedbackDialogProps) {
  const { open, onOpenChange, submitting = false, onSubmit } = props;
  const titleId = useId();
  const glowId = useId();
  const [selected, setSelected] = useState<ReadonlySet<MessageDislikeReasonId>>(new Set());
  const [detail, setDetail] = useState("");

  useEffect(() => {
    if (!open) return;
    setSelected(new Set());
    setDetail("");
  }, [open]);

  const otherSelected = selected.has(MESSAGE_DISLIKE_OTHER_ID);
  const canSubmit = selected.size > 0 && (!otherSelected || detail.trim().length > 0);

  const toggleReason = useCallback((id: MessageDislikeReasonId) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleSubmit = useCallback(() => {
    if (!canSubmit || submitting) return;
    const reasons = MESSAGE_DISLIKE_REASON_IDS.filter((id) => selected.has(id));
    const trimmed = otherSelected ? detail.trim().slice(0, MESSAGE_DISLIKE_DETAIL_MAX) : "";
    onSubmit({ reasons, detail: trimmed });
  }, [canSubmit, detail, onSubmit, otherSelected, selected, submitting]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-black/20" />
        <DialogPrimitive.Popup
          aria-labelledby={titleId}
          className={cn(
            "fixed top-1/2 start-1/2 z-50 -translate-x-1/2 rtl:translate-x-1/2 -translate-y-1/2 outline-none",
            "w-[min(410px,calc(100%-2rem))] overflow-visible rounded-lg",
            "bg-[linear-gradient(177deg,#FFFADF_2%,#FFFFFF_35%)] shadow-[0px_5px_12px_0px_rgba(59,64,80,0.1)]",
            "dark:bg-[var(--mw-dialog-surface)] dark:[background-image:none]",
            "duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
            "data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          )}
        >
          <svg
            aria-hidden
            className="pointer-events-none absolute end-0 top-0 h-[90px] w-[291px] blur-[50px] dark:hidden"
            viewBox="0 0 291 90"
            fill="none"
          >
            <defs>
              <linearGradient id={glowId} x1="0%" y1="35%" x2="100%" y2="65%">
                <stop offset="38%" stopColor="rgb(255,194,148)" stopOpacity="0.92" />
                <stop offset="100%" stopColor="rgb(255,194,148)" stopOpacity="0.5" />
              </linearGradient>
            </defs>
            <path d="M0 15.5L291 90V0H88L0 15.5Z" fill={`url(#${glowId})`} />
          </svg>

          <img
            src={feedbackMascotUrl}
            alt=""
            aria-hidden
            // MasterGo 946:43837 hua948：76×81，距顶 30、距右 34。
            className="pointer-events-none absolute end-[34px] top-[30px] size-[76px] h-[81px] w-[76px] object-contain"
            draggable={false}
          />

          <DialogPrimitive.Close
            type="button"
            aria-label={t("session.feedback.close")}
            disabled={submitting}
            // MasterGo 946:43837 closeBtn：距顶 12、距右 8（410 弹窗内 x≈378 y≈12）。
            className="absolute end-2 top-3 z-10 flex size-6 items-center justify-center text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-2)] disabled:opacity-40"
          >
            <MessageFeedbackCloseIcon />
          </DialogPrimitive.Close>

          <div className="relative z-[1] flex flex-col px-6 pb-6 pt-6">
            <DialogPrimitive.Title
              id={titleId}
              className="pe-8 text-[18px] font-medium leading-6 text-[var(--mw-gray-1)]"
            >
              {t("session.feedback.dislike_title")}
            </DialogPrimitive.Title>

            <div className="mt-6 flex flex-col gap-4">
              <div className="flex flex-wrap gap-3">
                {MESSAGE_DISLIKE_REASON_IDS.map((id) => {
                  const active = selected.has(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={active}
                      disabled={submitting}
                      onClick={() => toggleReason(id)}
                      className={cn(
                        "h-8 rounded border px-4 text-[14px] leading-[22px] transition-colors disabled:opacity-40",
                        active
                          ? "border-[var(--mw-brand)] text-[var(--mw-gray-2)]"
                          : "border-[var(--mw-gray-7)] text-[var(--mw-gray-2)] hover:border-[var(--mw-gray-5)]",
                      )}
                    >
                      {t(REASON_LABEL_KEY[id])}
                    </button>
                  );
                })}
              </div>

              {otherSelected ? (
                <div className="relative h-20 w-full shrink-0 rounded-[3px] border border-[var(--mw-gray-7)] bg-white dark:bg-[var(--mw-workspace-card)]">
                  <textarea
                    value={detail}
                    maxLength={MESSAGE_DISLIKE_DETAIL_MAX}
                    disabled={submitting}
                    placeholder={t("session.feedback.detail_placeholder")}
                    aria-label={t("session.feedback.detail_placeholder")}
                    onChange={(event) => {
                      setDetail(event.target.value.slice(0, MESSAGE_DISLIKE_DETAIL_MAX));
                    }}
                    className="h-full w-full resize-none bg-transparent px-2 py-[5px] pb-6 text-[14px] leading-[22px] text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] disabled:opacity-40"
                  />
                  <span className="pointer-events-none absolute bottom-1 end-2 text-[12px] leading-5 text-[var(--mw-gray-4)]">
                    {detail.length}/{MESSAGE_DISLIKE_DETAIL_MAX}
                  </span>
                </div>
              ) : null}
            </div>

            <div className="mt-6 flex shrink-0 justify-center">
              <button
                type="button"
                disabled={!canSubmit || submitting}
                onClick={handleSubmit}
                className={cn(
                  "h-10 min-w-[112px] rounded px-6 text-[16px] leading-6 text-white transition-opacity",
                  "bg-[var(--mw-brand)] disabled:cursor-not-allowed disabled:opacity-40",
                )}
              >
                {t("session.feedback.submit")}
              </button>
            </div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

type MessageFeedbackActionsProps = {
  /** 当前助手轮次锚点消息 id（→ evaluateParamList.msgId）。 */
  messageId: string;
};

function feedbackErrorMessage(error: unknown): string {
  if (error instanceof StaffApiError && error.message.trim()) return error.message;
  if (error instanceof Error && error.message.trim()) return error.message;
  return t("session.feedback.report_failed");
}

/**
 * 对话结果操作条：点赞 / 点踩。
 * 点赞即时上报 type=1；点踩打开反馈弹窗，提交后上报 type=2（多选 → 多条 param）。
 */
export function MessageFeedbackActions(props: MessageFeedbackActionsProps) {
  const { messageId } = props;
  const [reaction, setReaction] = useState<MessageReaction>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [dislikeBusy, setDislikeBusy] = useState(false);

  const onLike = useCallback(async () => {
    if (likeBusy || dislikeBusy) return;
    if (shouldSkipRepeatLike(reaction)) return;
    setLikeBusy(true);
    try {
      await reportConversationEvaluate([buildLikeParam(messageId)]);
      setReaction("up");
      toast.success(t("session.feedback.like_thanks"));
    } catch (error) {
      toast.error(feedbackErrorMessage(error));
    } finally {
      setLikeBusy(false);
    }
  }, [dislikeBusy, likeBusy, messageId, reaction]);

  const onDislike = useCallback(() => {
    if (likeBusy || dislikeBusy) return;
    setDialogOpen(true);
  }, [dislikeBusy, likeBusy]);

  const onDislikeSubmit = useCallback(
    async (payload: { reasons: MessageDislikeReasonId[]; detail: string }) => {
      if (dislikeBusy) return;
      setDislikeBusy(true);
      try {
        await reportConversationEvaluate(
          buildDislikeParams({
            msgId: messageId,
            codes: payload.reasons,
            remark: payload.detail,
          }),
        );
        setReaction("down");
        setDialogOpen(false);
        toast.success(t("session.feedback.dislike_thanks"));
      } catch (error) {
        toast.error(feedbackErrorMessage(error));
      } finally {
        setDislikeBusy(false);
      }
    },
    [dislikeBusy, messageId],
  );

  return (
    <>
      <MessageAction tooltip={t("session.feedback.like")}>
        <button
          type="button"
          aria-label={t("session.feedback.like")}
          aria-pressed={reaction === "up"}
          aria-busy={likeBusy}
          data-message-id={messageId}
          aria-disabled={likeBusy || dislikeBusy}
          onClick={() => {
            if (likeBusy || dislikeBusy) return;
            void onLike();
          }}
          className={cn(
            MESSAGE_ACTION_HIT_CLASS,
            reaction === "up" && "bg-[var(--mw-gray-9)]",
            (likeBusy || dislikeBusy) && "pointer-events-none",
          )}
        >
          {reaction === "up" ? <MessageActionLikeFilledIcon /> : <MessageActionLikeIcon />}
        </button>
      </MessageAction>
      <MessageAction tooltip={t("session.feedback.dislike")}>
        <button
          type="button"
          aria-label={t("session.feedback.dislike")}
          aria-pressed={reaction === "down"}
          data-message-id={messageId}
          aria-disabled={likeBusy || dislikeBusy}
          onClick={() => {
            if (likeBusy || dislikeBusy) return;
            onDislike();
          }}
          className={cn(
            MESSAGE_ACTION_HIT_CLASS,
            reaction === "down" && "bg-[var(--mw-gray-9)]",
            (likeBusy || dislikeBusy) && "pointer-events-none",
          )}
        >
          {reaction === "down" ? <MessageActionDislikeFilledIcon /> : <MessageActionDislikeIcon />}
        </button>
      </MessageAction>
      <MessageDislikeFeedbackDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (dislikeBusy) return;
          setDialogOpen(open);
        }}
        submitting={dislikeBusy}
        onSubmit={(payload) => {
          void onDislikeSubmit(payload);
        }}
      />
    </>
  );
}
