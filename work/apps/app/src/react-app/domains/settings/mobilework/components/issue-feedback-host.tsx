/** @jsxImportSource react */
import { create } from "zustand";
import type { FeedbackExceptionContext } from "@openwork/types/session-failure";

import { IssueFeedbackDialog } from "./issue-feedback-dialog";

export interface IssueFeedbackRequest {
  /** 预填意见内容（异常/错误文本，用户可继续补充）。 */
  defaultContent: string;
  /** 会话上下文（有则带该会话对话日志；命令式场景通常为 null）。 */
  session: { workspaceId: string; sessionId: string } | null;
  /** 异常卡片的现场片段：打包进 feedback/exception-context.json（SRS 4.2.6 BR-11）。 */
  exceptionContext?: FeedbackExceptionContext | null;
}

/**
 * 全局一键上报弹窗状态。用 store 而不是模块级 listener：命令式调用（toast、
 * 错误卡）可能发生在宿主挂载之前，状态先落 store、宿主挂载后即渲染，不会被静默丢掉。
 */
type IssueFeedbackStore = {
  request: IssueFeedbackRequest | null;
  open: (request: IssueFeedbackRequest) => void;
  close: () => void;
};

const useIssueFeedbackStore = create<IssueFeedbackStore>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

/** 打开全局一键上报弹窗（供 toast、命令式错误提示等非组件场景调用）。 */
export function openIssueFeedbackReport(request: IssueFeedbackRequest): void {
  useIssueFeedbackStore.getState().open(request);
}

/**
 * 全局一键上报弹窗宿主（挂在应用根部）：命令式场景经 openIssueFeedbackReport
 * 触发；弹窗与任务级一键上报同款（IssueFeedbackDialog）。
 */
export function IssueFeedbackHost() {
  const request = useIssueFeedbackStore((state) => state.request);
  const close = useIssueFeedbackStore((state) => state.close);
  if (!request) return null;
  return (
    <IssueFeedbackDialog
      open
      onClose={close}
      defaultContent={request.defaultContent}
      session={request.session}
      exceptionContext={request.exceptionContext ?? null}
    />
  );
}
