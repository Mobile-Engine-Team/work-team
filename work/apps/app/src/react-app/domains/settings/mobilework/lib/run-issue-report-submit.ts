/**
 * 「一键上报」提交编排（设置页反馈弹窗与任务级意见弹窗共用一份）。
 *
 * 步骤：建暂存 → 逐张投图片 → 拉并投递对话日志 → 提交 → 清 requestId。
 * 两张弹窗的差异只在入参（mode / 勾选态 / 会话集合 / feedbackType），编排不再各写
 * 一遍——分开写时已经出现过「图片随日志开关被一起丢掉」这类只在一侧存在的问题。
 *
 * 图片与意见文本始终打包；`includeConversationLogs` 只决定 chat/ 对话日志。
 */

import { createOpenworkServerClient } from "@/app/lib/openwork-server";
import { t } from "@/i18n";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import type { FeedbackExceptionContext } from "@openwork/types/session-failure";

import {
  collectReportablePermissionDecisions,
  listReportablePermissionSessions,
} from "@/react-app/domains/session/permission-decision-log";
import { getSessionPermissionModeState } from "@/react-app/domains/session/permission-policy";

import { collectConversationLog } from "./collect-conversation-logs";
import type { CompressedFeedbackImage } from "./compress-image";
import {
  FeedbackReportIpcError,
  addExceptionContext,
  addFeedbackConversationLog,
  addFeedbackImage,
  addPermissionDecisions,
  clearFeedbackRequestId,
  prepareFeedbackStaging,
  submitFeedbackReportRequest,
  type FeedbackReportSubmitResult,
} from "./feedback-report-client";

export interface IssueReportSession {
  workspaceId: string;
  sessionId: string;
}

export interface RunIssueReportSubmitInput {
  requestId: string;
  content: string;
  mode: "upload" | "desktop";
  /** 是否勾选了运行日志。 */
  includeRuntimeLogs: boolean;
  /** 是否勾选了对话日志（与 sessions 是否为空无关，保持用户勾选口径）。 */
  includeConversationLogs: boolean;
  images: readonly CompressedFeedbackImage[];
  /** 需要打包进 chat/ 的会话；为空时不拉日志、也不需要登录态。 */
  sessions: readonly IssueReportSession[];
  /** 异常卡片的现场片段；普通意见反馈不传。 */
  exceptionContext?: FeedbackExceptionContext | null;
  /** 任务级意见上报固定传 PROBLEM；不传由主进程按勾选派生。 */
  feedbackType?: "PROBLEM" | "LOG";
}

export async function runIssueReportSubmit(
  input: RunIssueReportSubmitInput,
): Promise<FeedbackReportSubmitResult> {
  const { requestId } = input;
  await prepareFeedbackStaging(requestId);
  for (const image of input.images) {
    await addFeedbackImage(requestId, image.name, image.bytes);
  }
  // 权限决策片段（只有 L2/L3）与对话日志勾选无关：SRS v1.1 4.1.5 把它列为中/高风险
  // 决策的固定上报内容，且带档位与开启时间。没选会话（未勾对话日志、设置页）时，
  // 用当前进程里所有有 L2/L3 记录的会话兜底，否则这条片段会随勾选一起消失。
  const permissionSessions =
    input.sessions.length > 0 ? input.sessions : listReportablePermissionSessions();
  for (const session of permissionSessions) {
    const modeState = getSessionPermissionModeState(session.workspaceId, session.sessionId);
    await addPermissionDecisions(
      requestId,
      session.sessionId,
      collectReportablePermissionDecisions(session.sessionId),
      { mode: modeState.mode, changedAt: modeState.changedAt },
    );
  }
  // 异常现场片段与日志勾选无关：它是卡片所示码/状态/追踪编号的机器可读版本
  // (SRS v1.1 4.2.6 BR-11)，主进程校验失败即终止本次上传（BR-12）。
  if (input.exceptionContext) {
    await addExceptionContext(requestId, input.exceptionContext);
  }
  if (input.includeConversationLogs && input.sessions.length > 0) {
    const client = await createConversationLogClient();
    for (const session of input.sessions) {
      const log = await collectConversationLog(client, session.workspaceId, session.sessionId);
      await addFeedbackConversationLog(requestId, session.sessionId, log.content);
    }
  }
  const result = await submitFeedbackReportRequest({
    requestId,
    mode: input.mode,
    content: input.content,
    includeRuntimeLogs: input.includeRuntimeLogs,
    includeConversationLogs: input.includeConversationLogs,
    ...(input.feedbackType ? { feedbackType: input.feedbackType } : {}),
  });
  clearFeedbackRequestId();
  return result;
}

/** 拉对话日志要服务端连接；未登录按 login_required 抛出，由弹窗统一提示。 */
async function createConversationLogClient() {
  const { normalizedBaseUrl, resolvedToken, resolvedHostToken } = await resolveOpenworkConnection();
  if (!normalizedBaseUrl || !resolvedToken) {
    throw new FeedbackReportIpcError("login_required", t("mw_settings.help.report_login_required"));
  }
  return createOpenworkServerClient({
    baseUrl: normalizedBaseUrl,
    token: resolvedToken,
    hostToken: resolvedHostToken || undefined,
  });
}
