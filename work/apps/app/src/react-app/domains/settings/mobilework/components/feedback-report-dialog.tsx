/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { openPortalLegalPage } from "@/app/lib/desktop";
import { createOpenworkServerClient } from "@/app/lib/openwork-server";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";

import { MwButton } from "../kit";
import {
  FeedbackReportIpcError,
  cancelFeedbackReportRequest,
  getOrCreateFeedbackRequestId,
  onFeedbackReportProgress,
} from "../lib/feedback-report-client";
import { loadFeedbackTasks, type FeedbackTask } from "../lib/feedback-report-tasks";
import { runIssueReportSubmit } from "../lib/run-issue-report-submit";
import { FeedbackContentField, useFeedbackImages } from "./feedback-content-field";

/**
 * 一键上报弹窗（高保真 15:20933「对话框-一键上报」，620×679）：意见内容（≤150 字，
 * 可粘贴/选择图片 ≤6 张）+ 日志类型（运行日志/对话日志）+ 历史任务多选 +
 * 上报方式（上传意见箱/打包到桌面）。
 */
const CONTENT_MAX_LENGTH = 150;

type SubmitPhase = "idle" | "collecting" | "packing" | "uploading";

const PRIMARY_BUTTON_CLASS = "bg-[var(--mw-brand)] text-white hover:bg-[var(--mw-brand-dark)]";

export function FeedbackReportDialog(props: { open: boolean; onClose: () => void }) {
  const { open, onClose } = props;
  const [content, setContent] = useState("");
  const [includeRuntime, setIncludeRuntime] = useState(true);
  const [includeConversation, setIncludeConversation] = useState(true);
  const [tasks, setTasks] = useState<FeedbackTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"upload" | "desktop">("upload");
  const [phase, setPhase] = useState<SubmitPhase>("idle");
  const imagePicker = useFeedbackImages();
  const { images: feedbackImages, reset: resetImages } = imagePicker;

  const requestIdRef = useRef<string>("");
  // 任务列表的「本次打开已自动拉取」门禁：不能拿 tasks.length/tasksLoading 当判据，
  // 否则账号下没有历史任务（正常返回空列表）时 effect 会反复重拉。
  const tasksLoadedRef = useRef(false);

  // 弹窗打开即取 requestId（重试复用同一 id，服务端按 requestId 幂等去重），
  // 并重置任务列表门禁（每次打开自动拉取一次，刷新走按钮）。
  useEffect(() => {
    if (open) {
      requestIdRef.current = getOrCreateFeedbackRequestId();
      setPhase("idle");
      tasksLoadedRef.current = false;
    }
  }, [open]);

  // 主进程进度事件 → 弹窗状态（收集/打包/上传）。
  useEffect(() => {
    if (!open) return undefined;
    return onFeedbackReportProgress((progress) => {
      if (progress.requestId === requestIdRef.current) setPhase(progress.phase);
    });
  }, [open]);

  const loadTasks = useCallback(async () => {
    setTasksLoading(true);
    setTasksError(null);
    try {
      const { normalizedBaseUrl, resolvedToken, resolvedHostToken } = await resolveOpenworkConnection();
      if (!normalizedBaseUrl || !resolvedToken) {
        setTasks([]);
        setTasksError(t("mw_settings.help.report_login_required"));
        return;
      }
      const client = createOpenworkServerClient({
        baseUrl: normalizedBaseUrl,
        token: resolvedToken,
        hostToken: resolvedHostToken || undefined,
      });
      setTasks(await loadFeedbackTasks(client, {
        defaultWorkspaceName: t("mw_settings.help.report_workspace_default"),
      }));
    } catch {
      setTasks([]);
      setTasksError(t("mw_settings.help.report_tasks_load_failed"));
    } finally {
      setTasksLoading(false);
    }
  }, []);

  // 弹窗打开且勾选对话日志时自动拉取一次（门禁用 ref，刷新走按钮）。
  useEffect(() => {
    if (!open || !includeConversation || tasksLoadedRef.current) return;
    tasksLoadedRef.current = true;
    void loadTasks();
  }, [open, includeConversation, loadTasks]);

  const toggleTask = useCallback((sessionId: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(sessionId)) {
        next.delete(sessionId);
      } else {
        next.add(sessionId);
      }
      return next;
    });
  }, []);

  const handleClose = useCallback(() => {
    if (phase !== "idle") {
      // 取消提示交给 submit 链路的 catch（cancelled 分支）统一弹，避免双 toast。
      void cancelFeedbackReportRequest(requestIdRef.current);
    }
    onClose();
  }, [phase, onClose]);

  const handleSubmit = useCallback(async () => {
    if (phase !== "idle" || !content.trim()) return;
    const requestId = requestIdRef.current || getOrCreateFeedbackRequestId();
    requestIdRef.current = requestId;
    setPhase("collecting");
    try {
      const result = await runIssueReportSubmit({
        requestId,
        content: content.trim(),
        mode,
        includeRuntimeLogs: includeRuntime,
        includeConversationLogs: includeConversation,
        images: feedbackImages,
        // 勾选的会话按列表里的工作区归属打包；chat/ 日志由 includeConversationLogs
        // 单独门禁，权限决策片段仍按这些会话打包（勾选日志与否都生效）。
        sessions: tasks
          .filter((task) => selected.has(task.sessionId))
          .map((task) => ({ workspaceId: task.workspaceId, sessionId: task.sessionId })),
      });
      // 重置表单态（内容/图片/勾选），日志类型偏好保留便于连续上报。
      setContent("");
      resetImages();
      setSelected(new Set());
      if (result.mode === "desktop") {
        toast.success(t("mw_settings.help.report_success_desktop", { path: result.savedPath ?? "" }));
      } else {
        toast.success(t("mw_settings.help.report_success_upload"));
      }
      onClose();
    } catch (error) {
      if (error instanceof FeedbackReportIpcError && error.code === "cancelled") {
        toast.info(t("mw_settings.help.report_cancelled"));
        return;
      }
      // 面向用户只给产品文案；体积超限这类可操作原因单独给一句。真实错误进控制台。
      console.error("[feedback-report] 一键上报失败:", error);
      toast.error(
        error instanceof FeedbackReportIpcError && error.code === "too_large"
          ? t("mw_settings.help.report_too_large")
          : t("mw_settings.help.report_failed"),
      );
      // 失败保留 requestId（重试复用同一 id 幂等去重）；暂存由主进程终态清理。
      setPhase("idle");
    }
  }, [phase, content, includeConversation, includeRuntime, mode, selected, tasks, onClose, feedbackImages, resetImages]);

  if (!open) return null;

  const submitting = phase !== "idle";
  const submittingLabel =
    phase === "uploading"
      ? t("mw_settings.help.report_phase_uploading")
      : phase === "packing"
        ? t("mw_settings.help.report_phase_packing")
        : t("mw_settings.help.report_phase_collecting");

  // 必须走 Base UI 嵌套弹窗 + portal 到 body（高保真 15:20909：一键上报整体盖在设置之上）：
  // ① 设置弹窗是带 transform 的 fixed 容器，内联渲染时一键上报（连同蒙层）被限制在设置弹窗
  //    的盒子里——盖不住整个窗口，还随设置内容区一起滚，正是本次要修的两个问题；
  // ② 走 Base UI Dialog 才会登记为「嵌套弹窗」：父弹窗拿到 data-nested-dialog-open，
  //    Esc / 点蒙层只关一键上报、不再穿透关掉设置，设置内容区的滚动锁
  //    （app/index.css 的 .mw-settings-pane-scroll）也读这个属性；代价是蒙层要显式
  //    forceRender（见下），否则嵌套弹窗的蒙层不会被渲染。
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
    >
      <DialogPortal>
        {/* forceRender 不能省：Base UI 对嵌套弹窗默认不渲染它自己的蒙层（假定父弹窗已有蒙层），
            省掉就等于「一键上报打开后设置页与背后应用没有任何遮蔽」。 */}
        <DialogOverlay forceRender className="z-[60]" />
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.help.report_title")}
          className="fixed start-1/2 top-12 z-[60] flex max-h-[calc(100vh-96px)] w-[620px] max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-[8px] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-account-dialog-shadow)] outline-none rtl:translate-x-1/2"
        >
          {/* header */}
          <div className="flex items-center justify-between px-6 pt-5">
            <span className="text-[20px] font-medium leading-7 text-[var(--mw-gray-1)]">
              {t("mw_settings.help.report_title")}
            </span>
            <DialogPrimitive.Close
              aria-label={t("mw_settings.help.report_close")}
              className="flex size-6 items-center justify-center rounded-[4px] text-[16px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)]"
            >
              ✕
            </DialogPrimitive.Close>
          </div>
          <p className="px-6 pt-1 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
            {t("mw_settings.help.report_subtitle")}
          </p>

          {/* body（高保真 15:20933：内容高于弹窗可视区 → 内容区滚动） */}
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
            <section className="flex flex-col gap-2">
              <span className="text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
                {t("mw_settings.help.report_feedback_label")}
              </span>
              <FeedbackContentField
                value={content}
                onChange={setContent}
                maxLength={CONTENT_MAX_LENGTH}
                picker={imagePicker}
                textareaHeightClass="h-[136px]"
              />
            </section>

            <section className="flex flex-col gap-2">
              <span className="text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
                {t("mw_settings.help.report_log_type_label")}
              </span>
              <label className="flex cursor-pointer items-start gap-3 rounded-[4px] bg-[var(--mw-settings-card-surface,#F9FAFC)] p-3">
                <input
                  type="checkbox"
                  checked={includeRuntime}
                  onChange={(event) => setIncludeRuntime(event.target.checked)}
                  className="mt-1 size-4 accent-[var(--mw-brand)]"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                    {t("mw_settings.help.report_log_runtime")}
                  </span>
                  <span className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
                    {t("mw_settings.help.report_log_runtime_desc")}
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-[4px] bg-[var(--mw-settings-card-surface,#F9FAFC)] p-3">
                <input
                  type="checkbox"
                  checked={includeConversation}
                  onChange={(event) => setIncludeConversation(event.target.checked)}
                  className="mt-1 size-4 accent-[var(--mw-brand)]"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                    {t("mw_settings.help.report_log_conversation")}
                  </span>
                  <span className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
                    {t("mw_settings.help.report_log_conversation_desc")}
                  </span>
                </span>
              </label>
            </section>

            {includeConversation && (
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
                    {t("mw_settings.help.report_tasks_title")}
                  </span>
                  <div className="flex shrink-0 gap-2">
                    <MwButton variant="secondary" size="sm" disabled={tasksLoading} onClick={() => void loadTasks()}>
                      {t("mw_settings.help.report_refresh")}
                    </MwButton>
                    <MwButton
                      variant="secondary"
                      size="sm"
                      onClick={() => setSelected(new Set(tasks.map((task) => task.sessionId)))}
                    >
                      {t("mw_settings.help.report_select_all")}
                    </MwButton>
                    <MwButton variant="secondary" size="sm" onClick={() => setSelected(new Set())}>
                      {t("mw_settings.help.report_clear")}
                    </MwButton>
                  </div>
                </div>
                <span className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
                  {t("mw_settings.help.report_tasks_selected", { count: selected.size })}
                </span>
                {tasksError ? (
                  <p className="text-[12px] leading-5 text-[var(--mw-danger)]">{tasksError}</p>
                ) : tasks.length === 0 ? (
                  <p className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
                    {tasksLoading ? t("mw_settings.help.report_tasks_loading") : t("mw_settings.help.report_tasks_empty")}
                  </p>
                ) : (
                  <div className="flex max-h-[240px] flex-col gap-2 overflow-y-auto">
                    {tasks.map((task) => (
                      <label
                        key={task.sessionId}
                        className={`flex cursor-pointer items-center gap-3 rounded-[4px] p-3 ${
                          selected.has(task.sessionId) ? "bg-[var(--mw-brand-bg,#E5F3FF)]" : "bg-[var(--mw-settings-card-surface,#F9FAFC)]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(task.sessionId)}
                          onChange={() => toggleTask(task.sessionId)}
                          className="size-4 shrink-0 accent-[var(--mw-brand)]"
                        />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-[14px] leading-[22px] text-[var(--mw-gray-1)]">{task.title}</span>
                          <span className="truncate text-[12px] leading-5 text-[var(--mw-gray-3)]">
                            {t("mw_settings.help.report_task_workspace", { workspace: task.workspaceName })}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </section>
            )}

            <section className="flex flex-col gap-2">
              <span className="text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
                {t("mw_settings.help.report_mode_label")}
              </span>
              <div className="flex items-center gap-8 rounded-[4px] bg-[var(--mw-settings-card-surface,#F9FAFC)] p-3">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="feedback-report-mode"
                    checked={mode === "upload"}
                    onChange={() => setMode("upload")}
                    className="size-4 accent-[var(--mw-brand)]"
                  />
                  <span className="text-[14px] leading-[22px] text-[var(--mw-gray-2)]">
                    {t("mw_settings.help.report_mode_upload")}
                  </span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="feedback-report-mode"
                    checked={mode === "desktop"}
                    onChange={() => setMode("desktop")}
                    className="size-4 accent-[var(--mw-brand)]"
                  />
                  <span className="text-[14px] leading-[22px] text-[var(--mw-gray-2)]">
                    {t("mw_settings.help.report_mode_desktop")}
                  </span>
                </label>
              </div>
            </section>
          </div>

          {/* footer：隐私声明 + 操作按钮 */}
          <div className="flex flex-col gap-2 px-6 pb-5">
            <p className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
              {t("mw_settings.help.report_privacy_hint")}
              <button
                type="button"
                className="text-[var(--mw-brand)] hover:underline"
                onClick={() => {
                  openPortalLegalPage("privacy").catch(() => {
                    toast.error(t("mw_settings.common.open_link_failed"));
                  });
                }}
              >
                {t("mw_settings.help.report_privacy_link")}
              </button>
            </p>
            <div className="flex items-center justify-end gap-6">
              <MwButton variant="secondary" onClick={handleClose}>
                {t("mw_settings.help.report_close")}
              </MwButton>
              <MwButton
                variant="primary"
                className={PRIMARY_BUTTON_CLASS}
                disabled={submitting || !content.trim()}
                onClick={() => void handleSubmit()}
              >
                {submitting ? submittingLabel : t("mw_settings.help.report_submit")}
              </MwButton>
            </div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
