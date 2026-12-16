import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { notifyHitlPresentation } from "./hitl-presentation";
/**
 * 后台自动应答执行器 —— 工作区级单一入口（SRS v1.1 4.1.5 的 L0/L1/L2 放行通道）。
 *
 * 触发时机不变：pending 权限缓存（SSE asked 与快照重播种的唯一落点）一旦写入，就对
 * 该缓存键对应的会话执行判定并后台 `reply once`，不看该会话是否被选中、是否在屏幕上。
 *
 * 判定不再是「镜像整类放行 ∪ 只读命令」，而是统一的决策 + 策略：
 *   1. `classifyPendingPermission` 给出 L0–L3（shell 命令、edit、read、会话内操作同一入口）；
 *   2. `permission-policy` 按档位与会话授权给处置：L0/L1 恒放行；L2/L3 在完全访问或
 *      已授权同类别时放行（产品 20261027 确认完全访问不再弹权限卡）。完全访问沿父子
 *      会话链生效：子智能体没有自己的显式档位时沿用父会话，落在子会话的请求不再弹卡。
 * 引擎侧显式 deny 仍然优先（自动白名单不能越过用户/上游写下的拒绝）。
 *
 * 可靠性语义保持不变：
 * - 在途去重：同一 requestId 只 reply 一次（手动路径与订阅路径共用游标）；
 * - 失败降级：reply 真失败（非 NotFound）登记失败标记，该卡退回手动弹窗；
 * - 无连接静默跳过：拿不到 baseUrl/auth 时不 reply、不记失败，重连后可再触发。
 */
import { toast } from "@/components/ui/sonner";
import type { PendingPermission } from "@/app/types";
import { t } from "@/i18n";
import { getReactQueryClient } from "../../infra/query-client";
import { replyPermissionSessionless } from "@/react-app/shell/hitl-reply";
import type { PermissionDecision } from "./permission-decision";
import { classifyPendingPermission } from "./permission-decision-context";
import {
  decidePermissionDisposition,
  getSessionGrants,
  resolvePermissionModeForRequest,
  type PermissionDisposition,
} from "./permission-policy";
import { recordPermissionDecision } from "./permission-decision-log";
import { getCachedSessionRuleset } from "./permission-session-rules";
import { sessionRulesetDenies, type SessionPermissionRuleset } from "./permission-ruleset";
import { currentWorkspaceSync, workspaceSyncLeaseOwner } from "./sync/sync-registry";
import { permissionKey } from "./sync/sync-types";

/** 正在后台 reply once 的 pending（手动路径与订阅路径共用的在途去重游标）。 */
const autoResolvingPermissionIds = new Map<string, { business: NonNullable<ReturnType<typeof currentWorkspaceSync>>["business"] }>();
/** 后台放行真失败的 pending —— 不再被渲染层过滤，退回手动弹窗。 */
let autoResolveFailedPermissionIds: ReadonlySet<string> = new Set<string>();
function publishFailures(next: ReadonlySet<string>): void {
  autoResolveFailedPermissionIds = next;
  notifyHitlPresentation();
}

export function clearAutoResolveFailure(requestId: string): void {
  if (!autoResolveFailedPermissionIds.has(requestId)) return;
  const next = new Set(autoResolveFailedPermissionIds);
  next.delete(requestId);
  publishFailures(next);
}

/** 顺序红线测试接缝：该条目当前是否已登记在途。 */
export function isAutoResolvingPermission(requestId: string): boolean {
  return autoResolvingPermissionIds.has(requestId);
}

/** 后台放行真失败登记：该条目退回手动弹窗（不再被过滤）。 */
export function noteAutoResolveFailure(requestId: string): void {
  if (autoResolveFailedPermissionIds.has(requestId)) return;
  publishFailures(new Set([...autoResolveFailedPermissionIds, requestId]));
}

export type AutoResolveEvaluation = {
  decision: PermissionDecision;
  disposition: PermissionDisposition;
  autoReason: "level" | "grant" | "full_mode";
};

/**
 * 单条 pending 的自动放行判定（渲染过滤与后台放行共用的唯一入口）。
 *
 * `denied` 表示引擎规则里已有显式拒绝：即使等级是 L0 也不能放。
 */
export function evaluatePendingPermission(args: {
  ruleset: SessionPermissionRuleset | undefined;
  autoResolveFailedIds: ReadonlySet<string>;
  permission: PendingPermission;
  workspaceId?: string;
  sessionId?: string;
  workspaceRoot?: string | null;
}): (AutoResolveEvaluation & { auto: boolean; denied: boolean }) | null {
  if (args.autoResolveFailedIds.has(args.permission.id)) return null;
  const denied = sessionRulesetDenies(args.ruleset, args.permission.permission);
  const workspaceId = args.workspaceId ?? "";
  // 缓存键是根会话（子智能体请求上浮），但等级与授权按请求自己的会话算：
  // SRS 4.1.13「父级的会话内允许不向子智能体传播」。档位不同 —— 完全访问是整条
  // 任务链的选择，子智能体沿用父会话的档位（`resolvePermissionModeForRequest`）。
  const cacheSessionId = args.sessionId ?? args.permission.sessionID ?? "";
  const ownerSessionId = args.permission.sessionID ?? cacheSessionId;
  const decision = classifyPendingPermission(workspaceId, cacheSessionId, args.permission, {
    workspaceRoot: args.workspaceRoot,
  });
  if (denied) {
    return { decision, disposition: "card", autoReason: "level", auto: false, denied };
  }
  const mode = resolvePermissionModeForRequest(workspaceId, ownerSessionId, cacheSessionId);
  const grants = getSessionGrants(workspaceId, ownerSessionId);
  const disposition = decidePermissionDisposition({
    level: decision.level,
    categoryKey: decision.categoryKey,
    mode,
    grants,
  });
  if (disposition !== "auto") {
    return { decision, disposition, autoReason: "level", auto: false, denied };
  }
  const autoReason =
    decision.level === "L2" || decision.level === "L3"
      ? mode === "full"
        ? "full_mode"
        : "grant"
      : "level";
  return { decision, disposition, autoReason, auto: true, denied };
}

/** 兼容旧调用点的谓词形态（渲染过滤用）。 */
export function isAutoAllowedPermission(args: {
  ruleset: SessionPermissionRuleset | undefined;
  autoResolveFailedIds: ReadonlySet<string>;
  permission: PendingPermission;
  workspaceId?: string;
  sessionId?: string;
  workspaceRoot?: string | null;
}): boolean {
  return evaluatePendingPermission(args)?.auto ?? false;
}

/** 自动放行命中计划：保持原列表顺序，排除在途/失败/非 auto 条目。 */
export function planAutoResolve(args: {
  pendingList: PendingPermission[];
  ruleset: SessionPermissionRuleset | undefined;
  autoResolvingIds: ReadonlySet<string>;
  autoResolveFailedIds: ReadonlySet<string>;
  workspaceId?: string;
  sessionId?: string;
  workspaceRoot?: string | null;
}): PendingPermission[] {
  return args.pendingList.filter(
    (pending) =>
      !args.autoResolvingIds.has(pending.id) &&
      (evaluatePendingPermission({
        ruleset: args.ruleset,
        autoResolveFailedIds: args.autoResolveFailedIds,
        permission: pending,
        workspaceId: args.workspaceId,
        sessionId: args.sessionId,
        workspaceRoot: args.workspaceRoot,
      })?.auto ?? false),
  );
}

/** 当前渲染判定使用的模块级失败集合（findActivePermission 的唯一事实源）。 */
export function autoResolveFailedPermissions(): ReadonlySet<string> {
  return autoResolveFailedPermissionIds;
}

/** 从活跃 sync 注册表解析该工作区的连接（baseUrl/auth），无连接返回 null。 */
function resolveWorkspaceSyncOptions(workspaceId: string) {
  return currentWorkspaceSync(workspaceId)?.input ?? null;
}

/** 测试接缝：reply 实现可注入（生产恒为 hitl-reply 的无目录应答）。 */
export type AutoResolveReplyFn = typeof replyPermissionSessionless;

let activeReplyFn: AutoResolveReplyFn = replyPermissionSessionless;

/** 测试专用：覆盖/还原订阅使用的 reply 实现（传 null 还原为生产实现）。 */
export function __setPermissionAutoResolveReplyForTest(fn: AutoResolveReplyFn | null): void {
  activeReplyFn = fn ?? replyPermissionSessionless;
}

/**
 * 对一个会话的 pending 权限缓存执行判定并后台放行。两个触发源共用：
 * 缓存订阅（本文件）与单测。幂等：在途/失败/非 auto 条目都被 plan 排除。
 */
export function runPermissionAutoResolveForSession(
  workspaceId: string,
  sessionId: string,
  replyFn: AutoResolveReplyFn = activeReplyFn,
): void {
  if (!workspaceId || !sessionId) return;
  const queryClient = getReactQueryClient();
  const pendingList =
    queryClient.getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId)) ?? [];
  if (pendingList.length === 0) return;
  const ruleset = getCachedSessionRuleset(workspaceId, sessionId);
  const syncOptions = resolveWorkspaceSyncOptions(workspaceId);
  if (!syncOptions) return;
  const entry = currentWorkspaceSync(workspaceId);
  if (!entry) return;
  const isCurrent = () => resolveWorkspaceSyncOptions(workspaceId) === syncOptions;
  const isSameBusiness = () => !entry.business.disposed && workspaceSyncLeaseOwner(workspaceId)?.business === entry.business;
  // 不在这里统一解析工作区根：子智能体请求的目录可能与根会话不同，由判定入口按
  // 请求自己的 sessionID 解析（拿不到再沿父链回落）。
  const targets = planAutoResolve({
    pendingList,
    ruleset,
    autoResolvingIds: new Set([...autoResolvingPermissionIds].filter(([, owner]) => owner.business === entry.business).map(([id]) => id)),
    autoResolveFailedIds: autoResolveFailedPermissionIds,
    workspaceId,
    sessionId,
  });
  if (targets.length === 0) return;
  for (const pending of targets) {
    const evaluation = evaluatePendingPermission({
      ruleset,
      autoResolveFailedIds: autoResolveFailedPermissionIds,
      permission: pending,
      workspaceId,
      sessionId,
    });
    const attempt = { business: entry.business };
    autoResolvingPermissionIds.set(pending.id, attempt);
    void (async () => {
      try {
        await replyFn({
          baseUrl: syncOptions.baseUrl,
          auth: syncOptions.opencodeAuth,
          expectedIdentity: syncOptions.executionIdentity,
          assertCurrent: syncOptions.assertCurrent,
          requestID: pending.id,
          workspaceId,
          // 卡上自带所属会话:据此解析真实目录，服务端首选命中；解析不到会退回扇出。
          sessionId: pending.sessionID,
          reply: "once",
          drop: () => {
            if (!isCurrent()) return;
            queryClient.setQueryData<PendingPermission[]>(
              permissionKey(workspaceId, sessionId),
              (current = []) => current.filter((item) => item.id !== pending.id),
            );
            clearAutoResolveFailure(pending.id);
            if (evaluation) {
              const ownerSessionId = pending.sessionID || sessionId;
              recordPermissionDecision({
                workspaceId,
                sessionId,
                originSessionId: ownerSessionId,
                requestId: pending.id,
                callId: pending.tool?.callID,
                permission: pending.permission,
                decision: evaluation.decision,
                disposition: "auto",
                autoReason: evaluation.autoReason,
                mode: resolvePermissionModeForRequest(workspaceId, ownerSessionId, sessionId),
              });
            }
          },
          onStale: () => { if (isCurrent()) toast.info(t("session.permission_already_resolved")); },
        });
      } catch {
        // 后台放行真失败：退回手动弹窗（findActivePermission 不再过滤该条目），
        // 不静默吞掉 —— 徽章保持「待确认」是合法的真实等待。
        if (isSameBusiness()) noteAutoResolveFailure(pending.id);
      } finally {
        if (autoResolvingPermissionIds.get(pending.id) === attempt) autoResolvingPermissionIds.delete(pending.id);
      }
    })();
  }
}


/** 权限缓存键形状：[ "react-session-permissions", workspaceId, sessionId ]。 */
function parsePermissionCacheKey(queryKey: readonly unknown[]): {
  workspaceId: string;
  sessionId: string;
} | null {
  if (queryKey[0] !== "react-session-permissions") return null;
  const workspaceId = queryKey[1];
  const sessionId = queryKey[2];
  if (typeof workspaceId !== "string" || typeof sessionId !== "string") return null;
  if (!workspaceId || !sessionId) return null;
  return { workspaceId, sessionId };
}

let subscribedClient: ReturnType<typeof getReactQueryClient> | null = null;

/**
 * 启动工作区级自动放行订阅（幂等，随首个工作区 sync 挂载，之后常驻）。
 */
export function ensurePermissionAutoResolverStarted(): void {
  const client = getReactQueryClient();
  if (subscribedClient === client) return;
  subscribedClient = client;
  client
    .getQueryCache()
    .subscribe((event) => {
      if (event.type !== "added" && event.type !== "updated") return;
      const parsed = parsePermissionCacheKey(event.query.queryKey);
      if (!parsed) return;
      runPermissionAutoResolveForSession(parsed.workspaceId, parsed.sessionId, activeReplyFn);
    });
}

/** 测试专用：清空在途/失败游标。 */
export function __clearPermissionAutoResolveStateForTest(): void {
  autoResolvingPermissionIds.clear();
  if (autoResolveFailedPermissionIds.size) publishFailures(new Set());
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  autoResolvingPermissionIds.clear();
  if (autoResolveFailedPermissionIds.size) publishFailures(new Set());
});
