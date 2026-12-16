/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FeedbackExceptionContext } from "@openwork/types/session-failure";

import { openPortalLegalPage } from "@/app/lib/desktop";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { ISSUE_FEEDBACK_Z_INDEX } from "@/react-app/shell/overlay-layers";

import { MwButton } from "../kit";
import {
  FEEDBACK_CONTENT_MAX_LENGTH,
  FeedbackReportIpcError,
  cancelFeedbackReportRequest,
  getOrCreateFeedbackRequestId,
} from "../lib/feedback-report-client";
import { runIssueReportSubmit } from "../lib/run-issue-report-submit";
import { useEscapeClose } from "../lib/use-escape-close";
import { FeedbackContentField, useFeedbackImages } from "./feedback-content-field";

/**
 * 任务级意见反馈弹窗（高保真 13:4457 / 3:10494 / 15:24407，576×446）：
 * 50% 黑蒙层遮蔽整个客户端窗口、对话框居中；输入框（意见内容 ≤150 字 +
 * 图片 ≤6 张，见 FeedbackContentField）+「上传日志」勾选（默认勾选）。
 * 提交固定 feedbackType=PROBLEM（20261009 口径）；日志勾选时带运行日志与
 * 当前会话对话日志；未勾选时不带任何日志，包内仍含意见文本与所选图片
 * （最小 ZIP + feedback/image/，图片不随日志开关被丢）。
 */

const PRIMARY_BUTTON_CLASS = "bg-[var(--mw-brand)] text-white hover:bg-[var(--mw-brand-dark)]";

export interface IssueFeedbackDialogProps {
  open: boolean;
  onClose: () => void;
  /** 预填意见内容（对话轮次开篇语 / 异常诊断文本，用户可继续补充）。 */
  defaultContent: string;
  /** 当前会话（对话类场景的对话日志来源）；无会话时只带运行日志。 */
  session: { workspaceId: string; sessionId: string } | null;
  /** 异常卡片的现场片段（SRS 4.2.6 BR-11）；普通意见反馈不传。 */
  exceptionContext?: FeedbackExceptionContext | null;
}

export function IssueFeedbackDialog(props: IssueFeedbackDialogProps) {
  const { open, onClose, defaultContent, session, exceptionContext = null } = props;
  const [content, setContent] = useState(defaultContent);
  const [uploadLogs, setUploadLogs] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const requestIdRef = useRef("");
  const imagePicker = useFeedbackImages();
  const { reset: resetImages } = imagePicker;

  // 打开即重置表单与 requestId（失败重试复用同一 id，服务端按 requestId 幂等去重）。
  useEffect(() => {
    if (open) {
      setContent(defaultContent.slice(0, FEEDBACK_CONTENT_MAX_LENGTH));
      resetImages();
      setSubmitting(false);
      requestIdRef.current = getOrCreateFeedbackRequestId();
    }
  }, [open, defaultContent, resetImages]);

  const handleClose = useCallback(() => {
    if (submitting) {
      // 取消提示交给 submit 链路的 catch（cancelled 分支）统一弹，避免双 toast。
      void cancelFeedbackReportRequest(requestIdRef.current);
    }
    onClose();
  }, [submitting, onClose]);

  const handleSubmit = useCallback(async () => {
    if (submitting || !content.trim()) return;
    const requestId = requestIdRef.current || getOrCreateFeedbackRequestId();
    requestIdRef.current = requestId;
    setSubmitting(true);
    try {
      await runIssueReportSubmit({
        requestId,
        content: content.trim(),
        mode: "upload",
        includeRuntimeLogs: uploadLogs,
        includeConversationLogs: uploadLogs && Boolean(session),
        images: imagePicker.images,
        // 会话集合与日志勾选解耦：权限决策片段始终按本任务打包；chat/ 日志仍由
        // includeConversationLogs 单独门禁。
        sessions: session ? [session] : [],
        exceptionContext,
        // 任务级意见上报固定 PROBLEM（20261009 口径），不按勾选派生。
        feedbackType: "PROBLEM",
      });
      toast.success(t("mw_settings.issue_feedback.success"));
      onClose();
    } catch (error) {
      if (error instanceof FeedbackReportIpcError && error.code === "cancelled") {
        toast.info(t("mw_settings.help.report_cancelled"));
        return;
      }
      // 面向用户的失败文案统一（产品口径）；真实错误只进控制台，便于排障。
      console.error("[issue-feedback] 意见反馈上报失败:", error);
      toast.error(t("mw_settings.issue_feedback.failed"));
      // 失败保留 requestId（重试复用同一 id 幂等去重）；暂存由主进程终态清理。
      setSubmitting(false);
    }
  }, [submitting, content, uploadLogs, session, exceptionContext, onClose, imagePicker.images]);

  useEscapeClose(open, handleClose);

  if (!open || typeof document === "undefined") return null;

  // 必须 portal 到 body：消息列表根节点带 @container/message-list（container-type
  // 隐含 contain: layout），会成为 fixed 定位后代的包含块——内联渲染时蒙层只盖住
  // 对话区而非整个客户端窗口（与 message-selection-menu 同一回归点）。
  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/50 p-6"
      style={{ zIndex: ISSUE_FEEDBACK_Z_INDEX }}
      onClick={handleClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("mw_settings.issue_feedback.title")}
        className="flex max-h-[calc(100vh-48px)] w-[576px] flex-col overflow-y-auto rounded-[8px] bg-[var(--mw-dialog-surface)] shadow-xl dark:shadow-[var(--mw-account-dialog-shadow)]"
        onClick={(event) => event.stopPropagation()}
      >
        {/* header */}
        <div className="flex items-center justify-between px-6 pt-5">
          <span className="text-[20px] font-medium leading-7 text-[var(--mw-gray-1)]">
            {t("mw_settings.issue_feedback.title")}
          </span>
          <button
            type="button"
            aria-label={t("mw_settings.help.report_close")}
            onClick={handleClose}
            className="flex size-6 items-center justify-center rounded-[4px] text-[16px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)]"
          >
            ✕
          </button>
        </div>

        {/* body */}
        <div className="flex flex-col gap-4 px-6 py-4">
          <FeedbackContentField
            value={content}
            onChange={setContent}
            maxLength={FEEDBACK_CONTENT_MAX_LENGTH}
            picker={imagePicker}
            textareaHeightClass="h-[93px]"
          />

          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              checked={uploadLogs}
              onChange={(event) => setUploadLogs(event.target.checked)}
              className="mt-0.5 size-4 accent-[var(--mw-brand)]"
            />
            <span className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
              {t("mw_settings.issue_feedback.upload_logs_hint")}
              <button
                type="button"
                className="text-[var(--mw-brand)] hover:underline"
                onClick={() => {
                  openPortalLegalPage("privacy").catch(() => {
                    toast.error(t("mw_settings.common.open_link_failed"));
                  });
                }}
              >
                {t("mw_settings.issue_feedback.privacy_link")}
              </button>
            </span>
          </label>
        </div>

        {/* footer */}
        <div className="flex items-center justify-end gap-6 px-6 pb-5">
          <MwButton variant="secondary" onClick={handleClose}>
            {t("mw_settings.help.report_close")}
          </MwButton>
          <MwButton
            variant="primary"
            className={PRIMARY_BUTTON_CLASS}
            disabled={submitting || !content.trim()}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? t("mw_settings.issue_feedback.submitting")
              : t("mw_settings.issue_feedback.submit")}
          </MwButton>
        </div>
      </div>
    </div>,
    document.body,
  );
}
