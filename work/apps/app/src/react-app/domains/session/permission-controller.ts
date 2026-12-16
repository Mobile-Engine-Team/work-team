// 会话权限的渲染层组合根：档位切换、会话级授权、应答、确认队列。
//
// 与旧版（镜像时代）的差别：
// - 档位不再写引擎规则集，也不从规则集回读 —— 规则集恒为「放行打底 + bash/edit/
//   凭据 read 显式 ask」，档位活在 permission-policy（应用重启/新会话即默认）；
// - 「会话期间允许」不再追加 allow 规则，而是记一条类别授权（同等级 + 同影响类别，
//   R-09），由后台应答器按策略清卡；
// - 打开会话只做一件事：把缺的 ask 规则补进引擎（幂等，避免 ruleset 无限增长）。
//
// 依赖注入形状保持不变（route 每帧写 depsRef），replyPermissionSessionless 是唯一
// 单测接缝。
import type { Dispatch, RefObject, SetStateAction } from "react";
import { toast } from "@/components/ui/sonner";
import { unwrap, type OpencodeAuth } from "@/app/lib/opencode";
import { resolveRootSessionId } from "@/app/lib/session-parent-registry";
import type { Client, PendingPermission } from "@/app/types";
import { t } from "@/i18n";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import {
  autoResolveFailedPermissions,
  clearAutoResolveFailure,
  isAutoAllowedPermission,
  runPermissionAutoResolveForSession,
} from "@/react-app/domains/session/permission-auto-resolver";
import type { PermissionDecision } from "@/react-app/domains/session/permission-decision";
import { classifyPendingPermission } from "@/react-app/domains/session/permission-decision-context";
import { recordPermissionDecision } from "@/react-app/domains/session/permission-decision-log";
import { sendPermissionPolicyAudit } from "@/react-app/domains/session/permission-audit";
import {
  getSessionPermissionMode,
  grantSessionCategory,
  resolvePermissionModeForRequest,
  setSessionPermissionMode,
  type PermissionMode,
} from "@/react-app/domains/session/permission-policy";
import {
  missingSessionAskPermissionRules,
  type SessionPermissionRuleset,
} from "@/react-app/domains/session/permission-ruleset";
import { getCachedSessionRuleset, setCachedSessionRuleset } from "@/react-app/domains/session/permission-session-rules";
import {
  releaseActiveConfirmation,
  selectActiveConfirmation,
  type ConfirmationEntry,
} from "@/react-app/domains/session/confirmation-queue";
import { runSandboxAutoSettle } from "@/react-app/domains/session/sandbox-auto-settle";
import { permissionKey as reactPermissionKey } from "@/react-app/domains/session/sync/sync-types";
import { replyPermissionSessionless } from "@/react-app/shell/hitl-reply";
import { describeRouteError } from "@/react-app/shell/session-route-errors";

export type PermissionControllerDeps = {
  /** 连接与客户端快照。 */
  clients: {
    /** 当前选中工作区的引擎客户端(reply 的存在性闸门)。 */
    opencodeClient: Client | null;
    opencodeBaseUrl: string;
    selectedWorkspaceOpencodeAuth: OpencodeAuth | undefined;
    assertCurrent?: () => void;
  };
  /** 选择快照(按值,调用时即当帧最新)。 */
  selection: {
    selectedWorkspaceId: string;
    selectedSessionId: string | null;
  };
  /** route 既有动作(稳定引用);replyPermissionSessionless 为单测接缝。 */
  actions: {
    replyPermissionSessionless: typeof replyPermissionSessionless;
  };
  /** React state setters(身份天然稳定)。 */
  setters: {
    setPermissionReplyBusy: Dispatch<SetStateAction<boolean>>;
  };
  /** route 持有的可变 ref;控制器与 route 共享同一实例。 */
  refs: {
    /** workspaceOpencodeClient 定义在 route 更靠后的位置,经 ref 桥绕过声明顺序。 */
    workspaceOpencodeClientRef: RefObject<((workspaceId: string) => Client | null) | null>;
    permissionReplyBusyRef: RefObject<boolean>;
  };
};

export type PermissionController = {
  /** 打开会话：补齐缺失的 ask 规则（幂等），并缓存规则集供 deny 优先级判定。 */
  ensureSessionAskRuleset: (args: {
    client: Client;
    workspaceId: string;
    sessionId: string;
    isCancelled: () => boolean;
  }) => Promise<void>;
  /** 会话页切档：只改客户端策略（SRS 4.1.7，档位不落引擎）。 */
  changePermissionMode: (next: PermissionMode) => Promise<void>;
  /** 权限弹窗/沙箱面板「开启完全访问权限」按钮。 */
  enableFullAccess: (sessionId?: string) => Promise<void>;
  /** 首发建会话：登记档位与规则集缓存。 */
  seedCreatedSessionPermission: (args: {
    workspaceId: string;
    sessionId: string;
    ruleset: SessionPermissionRuleset;
    mode: PermissionMode;
  }) => void;
  /** 权限弹窗应答(once / reject / type 会话级放行)。 */
  respondPermission: (requestID: string, reply: "once" | "reject" | "type") => Promise<void>;
  /** 渲染层当前权限卡：跳过自动放行条目，按确认队列稳定取队首。 */
  findActivePermission: (args: {
    pendingList: PendingPermission[];
    workspaceId: string;
    sessionId: string | null;
  }) => PendingPermission | null;
};

export function createPermissionController(
  depsRef: RefObject<PermissionControllerDeps>,
): PermissionController {
  /** 从渲染缓存里移除一张 pending 权限卡。 */
  const dropPendingPermission = (
    id: string,
    selectedWorkspaceId: string,
    sessionId: string | null,
  ): void => {
    if (!selectedWorkspaceId || !sessionId) return;
    getReactQueryClient().setQueryData<PendingPermission[]>(
      reactPermissionKey(selectedWorkspaceId, sessionId),
      (current = []) => current.filter((permission) => permission.id !== id),
    );
    clearAutoResolveFailure(id);
  };

  // HITL 应答契约见 hitl-reply.ts：渲染层带上 pending 所属会话（卡上的 sessionID），
  // 由 hitl-reply 解析该会话的真实目录并随 reply 一起发；服务端以它为首选候选，
  // 未命中再扇出。扇出后仍 NotFound（已被处理/引擎重启清空）在此收口为清卡 + toast。
  const replyPermission = async (
    requestID: string,
    replyKind: "once" | "reject",
    sessionId: string,
  ): Promise<void> => {
    const { clients, selection, actions } = depsRef.current;
    const { opencodeClient, opencodeBaseUrl, selectedWorkspaceOpencodeAuth } = clients;
    const { selectedWorkspaceId } = selection;
    // 不静默：无连接必须抛错，让调用方记失败标记、把卡退回手动弹窗。
    if (!opencodeClient || !selectedWorkspaceId) {
      throw new Error("workspace opencode client unavailable");
    }
    await actions.replyPermissionSessionless({
      baseUrl: opencodeBaseUrl,
      auth: selectedWorkspaceOpencodeAuth,
      assertCurrent: clients.assertCurrent,
      requestID,
      workspaceId: selectedWorkspaceId,
      sessionId,
      reply: replyKind,
      drop: () => dropPendingPermission(requestID, selectedWorkspaceId, selection.selectedSessionId),
      onStale: () => toast.info(t("session.permission_already_resolved")),
    });
  };

  const decisionFor = (
    workspaceId: string,
    sessionId: string,
    permission: PendingPermission,
  ): PermissionDecision =>
    // 等级、授权与 AI 写入事实按请求自己的会话算（SRS 4.1.13）；档位例外 ——
    // 完全访问是整条任务链的选择，由 permission-policy 沿父子链继承。
    classifyPendingPermission(workspaceId, sessionId, permission);

  const isPermissionAutoAllowed = (
    workspaceId: string,
    sessionId: string | null,
    permission: PendingPermission,
  ): boolean => {
    if (!workspaceId || !sessionId) return false;
    return isAutoAllowedPermission({
      ruleset: getCachedSessionRuleset(workspaceId, sessionId),
      autoResolveFailedIds: autoResolveFailedPermissions(),
      permission,
      workspaceId,
      sessionId,
    });
  };

  const ensureSessionAskRuleset: PermissionController["ensureSessionAskRuleset"] = async (
    args,
  ) => {
    try {
      const session = unwrap(await args.client.session.get({ sessionID: args.sessionId }));
      if (args.isCancelled()) return;
      const existing = (session.permission ?? []) as SessionPermissionRuleset;
      const missing = missingSessionAskPermissionRules(existing);
      let ruleset = existing;
      if (missing.length > 0) {
        const updated = unwrap(
          await args.client.session.update({
            sessionID: args.sessionId,
            permission: missing,
          }),
        );
        ruleset = (updated.permission ?? [...existing, ...missing]) as SessionPermissionRuleset;
      }
      setCachedSessionRuleset(args.workspaceId, args.sessionId, ruleset);
      runPermissionAutoResolveForSession(args.workspaceId, args.sessionId);
    } catch {
      // 读不到就维持现状：引擎 live 求值仍会兜住 deny；缺 ask 规则时最坏是多一次
      // 通配兜底放行（与旧版行为一致），不会把 deny 变成放行。
    }
  };

  /**
   * 切档只改客户端策略。切到完全访问后立刻跑一次应答器，把已经排队的 L2 卡清掉
   * （缓存订阅只在缓存变化时触发，不感知策略变化）。
   */
  const changePermissionMode: PermissionController["changePermissionMode"] = async (next) => {
    const { selection } = depsRef.current;
    const { selectedWorkspaceId, selectedSessionId } = selection;
    if (!selectedWorkspaceId || !selectedSessionId) return;
    const previous = getSessionPermissionMode(selectedWorkspaceId, selectedSessionId);
    if (previous === next) return;
    setSessionPermissionMode(selectedWorkspaceId, selectedSessionId, next);
    sendPermissionPolicyAudit({
      workspaceId: selectedWorkspaceId,
      sessionId: selectedSessionId,
      kind: "mode_change",
      mode: next,
    });
    if (next === "full") {
      runPermissionAutoResolveForSession(selectedWorkspaceId, selectedSessionId);
      // 沙箱审批没有引擎侧 yolo 通道，完全访问的免打扰由客户端按 trustOnce 结算。
      runSandboxAutoSettle(
        selectedWorkspaceId,
        resolveRootSessionId(selectedWorkspaceId, selectedSessionId),
      );
    }
  };

  /**
   * 权限弹窗/沙箱面板上的「开启完全访问权限」：置 full 档、清掉已排队的 L0–L3 权限卡
   * （产品 20261027 确认完全访问不再弹权限卡），再结算沙箱待批。
   */
  const enableFullAccess = async (targetSessionId?: string): Promise<void> => {
    const { selection, refs } = depsRef.current;
    const { selectedWorkspaceId, selectedSessionId } = selection;
    const sessionId = targetSessionId ?? selectedSessionId;
    const { permissionReplyBusyRef } = refs;
    if (!selectedWorkspaceId || !sessionId) return;
    if (permissionReplyBusyRef.current) return;
    // 档位是任务级设置：确认弹窗承诺的是「当前任务」，而卡片可能来自子智能体
    // （sessionID 是子会话）。写入统一落到根会话，与输入区档位选择器同一事实源。
    const rootSessionId = resolveRootSessionId(selectedWorkspaceId, sessionId);
    setSessionPermissionMode(selectedWorkspaceId, rootSessionId, "full");
    sendPermissionPolicyAudit({
      workspaceId: selectedWorkspaceId,
      sessionId: rootSessionId,
      kind: "mode_change",
      mode: "full",
      detail: "enable_full_access",
    });
    // 待批请求统一缓存在根会话键下（子智能体的请求上浮），应答器按根键跑。
    runPermissionAutoResolveForSession(selectedWorkspaceId, rootSessionId);
    runSandboxAutoSettle(selectedWorkspaceId, rootSessionId);
  };

  const seedCreatedSessionPermission: PermissionController["seedCreatedSessionPermission"] =
    (args) => {
      setCachedSessionRuleset(args.workspaceId, args.sessionId, args.ruleset);
      setSessionPermissionMode(args.workspaceId, args.sessionId, args.mode);
    };

  const respondPermission = async (
    requestID: string,
    reply: "once" | "reject" | "type",
  ): Promise<void> => {
    const { clients, selection, setters, refs } = depsRef.current;
    const { opencodeClient } = clients;
    const { selectedWorkspaceId, selectedSessionId } = selection;
    const { setPermissionReplyBusy } = setters;
    const { permissionReplyBusyRef } = refs;
    if (!selectedWorkspaceId || !selectedSessionId) return;
    if (!opencodeClient) return;
    if (permissionReplyBusyRef.current) return;
    permissionReplyBusyRef.current = true;
    setPermissionReplyBusy(true);
    const pendingList =
      getReactQueryClient().getQueryData<PendingPermission[]>(
        reactPermissionKey(selectedWorkspaceId, selectedSessionId),
      ) ?? [];
    const target = pendingList.find((permission) => permission.id === requestID);
    const ownerSessionId = target?.sessionID ?? selectedSessionId;
    try {
      if (reply === "type") {
        if (!target) throw new Error(`permission request not found: ${requestID}`);
        const decision = decisionFor(selectedWorkspaceId, ownerSessionId, target);
        // L2/L3 都可授权（产品 20261027 确认红线保留该功能）；L0/L1 不弹卡也不需要授权。
        if (!grantSessionCategory(selectedWorkspaceId, ownerSessionId, {
          level: decision.level,
          categoryKey: decision.categoryKey,
        })) {
          return;
        }
        sendPermissionPolicyAudit({
          workspaceId: selectedWorkspaceId,
          sessionId: ownerSessionId,
          kind: "session_grant",
          mode: resolvePermissionModeForRequest(
            selectedWorkspaceId,
            ownerSessionId,
            selectedSessionId,
          ),
          detail: decision.categoryKey,
        });
        // 用户明确再次授权的是这一条请求；只解除它的失败锁，不重试其他失败条目。
        clearAutoResolveFailure(requestID);
        // 授权命中后由应答器统一清卡（含刚点的这条），不再手写 reply 循环。
        // 缓存键与确认队列键都是根会话（子智能体请求上浮），按根键跑才能清到眼前这张卡。
        runPermissionAutoResolveForSession(selectedWorkspaceId, selectedSessionId);
        releaseActiveConfirmation(selectedWorkspaceId, selectedSessionId, requestID);
        return;
      }
      const mode = resolvePermissionModeForRequest(
        selectedWorkspaceId,
        ownerSessionId,
        selectedSessionId,
      );
      await replyPermission(requestID, reply, ownerSessionId);
      if (target) {
        recordPermissionDecision({
          workspaceId: selectedWorkspaceId,
          sessionId: selectedSessionId,
          originSessionId: ownerSessionId,
          requestId: target.id,
          callId: target.tool?.callID,
          permission: target.permission,
          decision: decisionFor(selectedWorkspaceId, ownerSessionId, target),
          disposition: reply === "once" ? "allow_once" : "reject",
          mode,
        });
      }
      releaseActiveConfirmation(selectedWorkspaceId, selectedSessionId, requestID);
    } catch (error) {
      toast.error(t("app.error_request_failed"), {
        description: describeRouteError(error),
      });
    } finally {
      permissionReplyBusyRef.current = false;
      setPermissionReplyBusy(false);
    }
  };

  const findActivePermission: PermissionController["findActivePermission"] = (args) => {
    const { workspaceId, sessionId } = args;
    const visible = args.pendingList.filter(
      (permission) => !isPermissionAutoAllowed(workspaceId, sessionId, permission),
    );
    if (visible.length === 0) return null;
    if (!workspaceId || !sessionId) return visible[0] ?? null;
    const entries: ConfirmationEntry[] = visible.map((permission) => ({
      id: permission.id,
      level: decisionFor(workspaceId, sessionId, permission).level,
      receivedAt: permission.receivedAt,
    }));
    const active = selectActiveConfirmation(workspaceId, sessionId, entries);
    if (!active) return null;
    return visible.find((permission) => permission.id === active.id) ?? null;
  };

  return {
    ensureSessionAskRuleset,
    changePermissionMode,
    enableFullAccess,
    seedCreatedSessionPermission,
    respondPermission,
    findActivePermission,
  };
}
