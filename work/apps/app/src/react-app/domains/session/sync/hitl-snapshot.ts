import { snapshotReadError } from "./snapshot-read-error";
import { sandboxPendingKey, type SandboxPending } from "../sandbox-state";
import type { PermissionRequest, QuestionRequest } from "@opencode-ai/sdk/v2/client";

import { getReactQueryClient } from "../../../infra/query-client";
import type { createClient } from "@/app/lib/opencode";
import { captureSessionDirectoryRead, resolveSessionDirectory } from "@/app/lib/session-directory-registry";
import { isDescendantSession } from "@/app/lib/session-parent-registry";
import type { PendingPermission, PendingQuestion } from "@/app/types";
import { useSessionActivityStore } from "../status/session-activity-store";
import { permissionKey, questionKey } from "./sync-types";

/**
 * 该请求是否归属这个会话视角 —— 自身的，或它某个子智能体（后代会话）的。
 *
 * 快照拉的是 `permission.list({ directory })`，本来就含同目录下所有会话的 pending，
 * 其中包括子智能体。此前用严格 `=== sessionId` 过滤把它们全丢了，于是刷新页面后
 * 卡住的子智能体请求就再也看不见（与事件通道同一个病：见 event-router 的上浮处理）。
 * 同目录里的**无关**会话仍会被排除 —— 后代判定走父链，不是简单的同目录即算。
 */
function belongsToSessionView(workspaceId: string, sessionId: string, requestSessionId: string) {
  return requestSessionId === sessionId || isDescendantSession(workspaceId, sessionId, requestSessionId);
}

export function withReceivedAt(permission: PermissionRequest, receivedAt: number): PendingPermission {
  return { ...permission, receivedAt };
}

export function questionWithReceivedAt(question: QuestionRequest, receivedAt: number): PendingQuestion {
  return { ...question, receivedAt };
}

export function sortPermissions(a: PendingPermission, b: PendingPermission) {
  return a.receivedAt - b.receivedAt || a.id.localeCompare(b.id);
}

export function sortQuestions(a: PendingQuestion, b: PendingQuestion) {
  return a.receivedAt - b.receivedAt || a.id.localeCompare(b.id);
}

export function seedPermissionState(
  workspaceId: string,
  sessionId: string,
  permissions: PermissionRequest[],
  options: { snapshotStartedAt?: number } = {},
) {
  const queryClient = getReactQueryClient();
  const now = Date.now();
  const pending = queryClient.setQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId), (current = []) => {
    const receivedAtById = new Map(current.map((permission) => [permission.id, permission.receivedAt]));
    const seeded = permissions.flatMap((permission) =>
      belongsToSessionView(workspaceId, sessionId, permission.sessionID)
        ? [withReceivedAt(permission, receivedAtById.get(permission.id) ?? now)]
        : [],
    );
    const seededIds = new Set(seeded.map((permission) => permission.id));
    const snapshotStartedAt = options.snapshotStartedAt;
    const liveAfterSnapshot =
      typeof snapshotStartedAt === "number"
        ? current.filter(
            (permission) =>
              belongsToSessionView(workspaceId, sessionId, permission.sessionID) &&
              permission.receivedAt > snapshotStartedAt &&
              !seededIds.has(permission.id),
          )
        : [];
    return [...seeded, ...liveAfterSnapshot].sort(sortPermissions);
  });
  useSessionActivityStore.getState().replaceWaitingRequests(workspaceId, sessionId, "permission", [
    ...(pending ?? []).map(item => item.id),
    ...(queryClient.getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, sessionId)) ?? []).map(item => `sandbox:${item.approvalId}`),
  ]);
}

export function seedQuestionState(
  workspaceId: string,
  sessionId: string,
  questions: QuestionRequest[],
  options: { snapshotStartedAt?: number } = {},
) {
  const queryClient = getReactQueryClient();
  const now = Date.now();
  const pending = queryClient.setQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId), (current = []) => {
    const receivedAtById = new Map(current.map((question) => [question.id, question.receivedAt]));
    const seeded = questions.flatMap((question) =>
      belongsToSessionView(workspaceId, sessionId, question.sessionID)
        ? [questionWithReceivedAt(question, receivedAtById.get(question.id) ?? now)]
        : [],
    );
    const seededIds = new Set(seeded.map((question) => question.id));
    const snapshotStartedAt = options.snapshotStartedAt;
    const liveAfterSnapshot =
      typeof snapshotStartedAt === "number"
        ? current.filter(
            (question) =>
              belongsToSessionView(workspaceId, sessionId, question.sessionID) &&
              question.receivedAt > snapshotStartedAt &&
              !seededIds.has(question.id),
          )
        : [];
    return [...seeded, ...liveAfterSnapshot].sort(sortQuestions);
  });
  useSessionActivityStore.getState().replaceWaitingRequests(
    workspaceId, sessionId, "question", (pending ?? []).map(item => item.id),
  );
}

/**
 * 唯一的 pending 权限/提问快照读取路径：始终带会话真实目录拉取。
 * 目录解析不到时直接跳过、不读不写（保留事件流已有状态），绝不用错误
 * 作用域的空列表覆盖缓存；读取失败同样静默保留现状（与事件通道一致）。
 */
export async function refreshPendingHitlRequests(input: {
  client: ReturnType<typeof createClient>;
  workspaceId: string;
  sessionId: string;
  /** 调用方已知目录时优先；否则查会话目录注册表。 */
  directory?: string;
  isCurrent: () => boolean;
  onReadFailure?: (error: unknown) => void;
}): Promise<"read" | "skipped" | "unavailable" | "stale"> {
  const directory = input.directory?.trim() || resolveSessionDirectory(input.workspaceId, input.sessionId);
  if (!directory) return "skipped";
  const owner = captureSessionDirectoryRead(input.workspaceId, input.sessionId);
  const isCurrent = () => owner.isCurrent() && input.isCurrent();
  const snapshotStartedAt = Date.now();
  try {
    if (!isCurrent()) return "stale";
    const [permissionsResult, questionsResult] = await Promise.all([
      input.client.permission.list({ directory }),
      input.client.question.list({ directory }),
    ]);
    if (!isCurrent()) return "stale";
    if (permissionsResult.data === undefined || questionsResult.data === undefined) {
      input.onReadFailure?.(snapshotReadError(permissionsResult.data === undefined ? permissionsResult : questionsResult));
      return "unavailable";
    }
    seedPermissionState(input.workspaceId, input.sessionId, permissionsResult.data, { snapshotStartedAt });
    seedQuestionState(input.workspaceId, input.sessionId, questionsResult.data, { snapshotStartedAt });
    return "read";
  } catch (error) {
    if (isCurrent()) input.onReadFailure?.(error);
    // 保留事件流已同步的 pending 状态：把等待中的审批卡清掉会搁浅正在运行的任务。
    return !isCurrent() ? "stale" : "unavailable";
  } finally { owner.release(); }
}
