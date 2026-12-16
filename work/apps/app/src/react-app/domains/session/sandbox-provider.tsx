import { useSessionActivityStore } from "./status/session-activity-store";
import { useHitlPresentationVersion } from "./hitl-presentation";
import { t } from "@/i18n";
import { applySandboxSnapshot, reconcileSandboxStatus, refreshSandboxSessionTree, sandboxSnapshotKey, sandboxPendingKey, type SandboxPending } from "./sandbox-state";
import { isSandboxApprovalAutoSettled, runSandboxAutoSettle, warmSandboxAutoSettleContext } from "./sandbox-auto-settle";
import { noteSandboxSessionTrust, noteSandboxTrustBatch } from "./sandbox-trust";
import { ensureSandboxFixedPolicy } from "@/react-app/domains/settings/mobilework/sandbox/default-policy";
/** @jsxImportSource react */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import type { Client } from "@/app/types";
import { resolveSessionDirectory } from "@/app/lib/session-directory-registry";
import type { SandboxDecision } from "@/app/lib/engine-sandbox";
import { FullAccessConfirmDialog, FullAccessNotesCard } from "@/react-app/domains/session/full-access-dialog";
import type { PermissionMode } from "@/react-app/domains/session/surface/composer/permission-picker";
import { isSandboxEffective, isSandboxPlatformSupported, latestSandboxFault, sandboxFaultKey, type SandboxFault } from "@/react-app/domains/shared/sandbox-status";
import {
  countRunningSandboxTasks,
  restartSandboxEngine,
  waitForSandboxEngineApplied,
} from "@/react-app/domains/shared/sandbox-engine-restart";

const SandboxContext = createContext<{
  /** 审批面板：由会话表面放进输入条上方的面板堆栈（与提问、权限面板同一位置）；无待批或已收起为 null。 */
  approvalPanel: ReactNode;
  /** 当前应在会话里提示的沙箱异常（最新一条，收起后按 key 抑制）；无异常或已收起为 null。 */
  fault: SandboxFault | null;
  dismissFault: () => void;
  /** 关闭沙箱：唤起二次确认（写 enabled=false，并重启引擎使其生效）。 */
  disableSandbox: () => void;
  /** 沙箱保护是否生效：权限选择器的“不豁免黑名单”提示与审批面板完全访问入口共用。 */
  protectionActive: boolean;
} | null>(null);
export const useSandboxControls = () => useContext(SandboxContext);
type Confirmation = { description: string; action: () => Promise<void>; runningTaskCount?: number };

/**
 * 审批操作行按钮（高保 477:45188）：高 30 / 圆角 4 / 14px 常规 / 左右内边距 16；
 * 拒绝用危险描边，完全访问用 warning 主按钮。按钮数量固定，不可用时置灰而不是隐藏。
 */
const approvalButtonBase = "inline-flex h-[30px] shrink-0 items-center justify-center rounded-[4px] border px-4 text-[14px] font-normal leading-[22px] transition-colors disabled:pointer-events-none";
const approvalButtonDisabled = "disabled:border-[var(--mw-gray-7)] disabled:bg-[var(--mw-gray-9)] disabled:text-[var(--mw-gray-4)]";
const approvalButtonNeutral = cn("border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-2)] hover:bg-[var(--mw-gray-9)]", approvalButtonDisabled);
const approvalButtonDanger = cn("border-[var(--mw-error)] bg-[var(--mw-surface)] text-[var(--mw-error)] hover:bg-[var(--mw-error-surface)]", approvalButtonDisabled);
const approvalButtonWarning = "border-transparent bg-[var(--mw-audit-risk-medium)] text-white hover:opacity-90 disabled:bg-[var(--mw-gray-7)] disabled:text-[var(--mw-gray-4)]";

/**
 * 审批按钮的 hover 说明（高保 477:45188）：短提示是深色气泡、4px 圆角、12/20；
 * 完全访问使用须知仍是可换行的白卡（4.4 图 7）。触发元素用 span 包住按钮，
 * 按钮禁用（提交中、连接异常或入口不可用）时仍能悬停看说明。
 */
const approvalHintClass = "rounded-[4px] bg-[var(--mw-gray-1)] px-3 py-1.5 text-[12px] leading-5 text-[var(--mw-gray-10)] shadow-[0_0_12px_rgba(0,0,0,0.12)]";
const approvalNotesClass = "border border-[var(--mw-gray-8)] bg-[var(--mw-surface)] px-3 py-1.5 text-[12px] leading-5 text-[var(--mw-gray-2)] shadow-[0_0_12px_rgba(0,0,0,0.12)] dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-tooltip-surface)] dark:text-dls-text";

function ApprovalButton(props: {
  label: string;
  hint?: ReactNode;
  hintVariant?: "hint" | "notes";
  hintClassName?: string;
  tone?: "neutral" | "danger" | "warning";
  disabled: boolean;
  onClick: () => void;
}) {
  const tone = props.tone ?? "neutral";
  const button = (
    <button
      type="button"
      disabled={props.disabled}
      className={cn(
        approvalButtonBase,
        tone === "danger" ? approvalButtonDanger : tone === "warning" ? approvalButtonWarning : approvalButtonNeutral,
      )}
      onClick={props.onClick}
    >
      {props.label}
    </button>
  );
  if (props.hint === undefined) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        {button}
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={6}
        showArrow={props.hintVariant !== "notes"}
        arrowClassName="bg-[var(--mw-gray-1)]"
        className={cn(props.hintVariant === "notes" ? approvalNotesClass : approvalHintClass, props.hintClassName)}
      >
        {props.hint}
      </TooltipContent>
    </Tooltip>
  );
}

/** 审批信息行（高保 477:45188）：标签 Gray3 14/22，值 Gray1 12/20 单行截断（完整路径靠 title 查看），间距 10。 */
function ApprovalRow(props: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="shrink-0 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{props.label}</span>
      <span className="min-w-0 flex-1 truncate text-[12px] leading-5 text-[var(--mw-gray-1)]" title={typeof props.value === "string" ? props.value : undefined}>{props.value}</span>
    </div>
  );
}

export function SandboxProvider({
  client,
  workspaceId,
  sessionId,
  endpoint,
  getPermissionMode,
  onEnableFullAccess,
  children,
}: {
  client: Client | null;
  endpoint: string;
  workspaceId: string;
  sessionId: string | null;
  /** 审批所属会话的权限档位；子会话审批上浮时按真实会话判定，不只看选中会话。 */
  getPermissionMode?: (sessionId: string) => PermissionMode;
  /** 审批面板“完全访问权限”入口；传目标会话，避免只作用于当前选中会话。 */
  onEnableFullAccess?: (sessionId: string) => void | Promise<void>;
  children: ReactNode;
}) {
  useHitlPresentationVersion();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  // 弹确认框时把「哪张审批」一起记下：确认后要按允许一次结算它，而待批列表随时可能变。
  const [fullAccessRequest, setFullAccessRequest] = useState<{ sessionId: string; approval: SandboxPending } | null>(null);
  // 审批面板收起（与权限面板同款）：只折起正文，标题条留在输入条上方；出现新审批时重新展开，审批仍在等待、不自动放行。
  const [approvalCollapsed, setApprovalCollapsed] = useState(false);
  // 已收起的异常身份键：同一异常只提示一次；换工作区/会话时复位（PRD 4.4 的卡片按会话呈现）。
  const [dismissedFault, setDismissedFault] = useState<string | null>(null);
  // macOS 未接入沙箱：不读状态、不按沙箱管辖权限，会话里也不出现审批与异常提示。
  const sandboxAvailable = isSandboxPlatformSupported();
  const status = useQuery({ queryKey: ["sandbox-status", workspaceId, endpoint], queryFn: async () => { const value = await client!.sandbox.status(); reconcileSandboxStatus(workspaceId, value); return value; }, enabled: !!client && sandboxAvailable,
    retry: false, refetchInterval: 5000, staleTime: 0 });
  const directory = sessionId ? resolveSessionDirectory(workspaceId, sessionId) : undefined;
  const pending = useQuery<SandboxPending[]>({ queryKey: sandboxPendingKey(workspaceId, sessionId ?? ""), queryFn: () => [], enabled: false });
  const activity = useSessionActivityStore(state => sessionId ? state.getStatus(workspaceId, sessionId) : "idle");
  const effective = isSandboxEffective(status.data ?? null);
  // 4.1：引擎就绪后把旧的处置模式/审批超时/超时默认决策改写为固定值；按实例幂等，
  // 与设置页共用同一份写队列。失败只记录，不阻塞会话，下次启动重试。
  useEffect(() => {
    if (!client || !effective || !status.data?.instanceId) return;
    void ensureSandboxFixedPolicy(client.sandbox, status.data.instanceId).catch((error: unknown) => {
      console.warn("[sandbox] 启动写回固定策略失败:", error);
    });
  }, [client, effective, status.data?.instanceId]);
  const recovery = useQuery({ queryKey: ["sandbox-recovery", workspaceId, sessionId, status.data?.instanceId, status.data?.connection.epoch],
    queryFn: () => refreshSandboxSessionTree(client!, workspaceId, sessionId!, directory ?? undefined),
    enabled: !!client && !!sessionId && effective, retry: false, staleTime: 0 });
  // 运行中只刷新根会话和已知待批子会话；不周期性遍历整棵历史子会话树。
  const snapshot = useQuery({ queryKey: sandboxSnapshotKey(workspaceId, sessionId ?? ""),
    queryFn: async () => {
      const ids = new Set([sessionId!, ...(pending.data ?? []).map(p => p.sessionID)]);
      const values = await Promise.all([...ids].map(async id => applySandboxSnapshot(workspaceId,
        await client!.sandbox.snapshot(id, resolveSessionDirectory(workspaceId, id) ?? undefined))));
      return values[0]!;
    },
    enabled: !!client && !!sessionId && effective && (activity !== "idle" && activity !== "error" || !!pending.data?.length),
    retry: false, refetchInterval: 2000 });
  useEffect(() => { setConfirmation(null); setActionError(""); setDismissedFault(null); setApprovalCollapsed(false); setFullAccessRequest(null); }, [workspaceId, client, sessionId]);
  // 展示口径：会被自动结算的待批（会话级授权、或完全访问档）不进面板 —— 用户已经授权过，
  // 不该再闪一条；结算失败达上限后 isSandboxApprovalAutoSettled 转假，卡片自动回到面板。
  const visiblePending = (pending.data ?? []).filter(item => !isSandboxApprovalAutoSettled(workspaceId, sessionId ?? "", item));
  const approval = visiblePending[0];
  useEffect(() => { setConfirmation(null); setActionError(""); setApprovalCollapsed(false); }, [approval?.token, status.data?.instanceId]);
  const perform = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try { await action(); } catch { setActionError(t("sandbox.submit_failed")); }
    finally { setBusy(false); }
  };
  const replyApproval = async (target: SandboxPending, decision: SandboxDecision, releaseBatch: boolean) => {
    if (!client || !sessionId) return;
    // 批次快照要在应答前取：应答成功会把这个审批从待批里清掉。
    const batch = releaseBatch
      ? (pending.data ?? []).filter(item => item.approvalId !== target.approvalId || item.token !== target.token)
      : [];
    const result = await client.sandbox.reply(target.sessionID, target.approvalId, target.token, decision, resolveSessionDirectory(workspaceId, target.sessionID) ?? undefined);
    const current = applySandboxSnapshot(workspaceId, result.snapshot);
    if (result.result === "inactive") {
      const stillPending = current.instanceId === target.instanceId && current.sessionID === target.sessionID
        && current.pending.some(item => item.approvalId === target.approvalId && item.token === target.token);
      if (stillPending) setActionError(t("sandbox.submit_failed"));
      else toast.info(t("sandbox.expired"));
    }
    if (!releaseBatch) return;
    // 「信任目录」= 本任务内后续所有审批都不再询问（2026-10-22 产品口径），含工作区之外的
    // 路径；黑名单命中的受保护路径仍逐条询问（例外在 sandbox-auto-settle 判定）。任一
    // 「允许类」处置把当前这一批待批一并结算 —— 两条都只登记授权，结算由
    // sandbox-auto-settle 执行。
    if (decision === "trustDir") {
      // 先把策略与主目录读进结算器：面板按缓存判「该不该展示」，预热过才不会让
      // 已授权的同批条目先闪一条。
      await warmSandboxAutoSettleContext(client, workspaceId);
      noteSandboxSessionTrust({ workspaceId, rootSessionId: sessionId });
    }
    if (decision !== "deny") {
      noteSandboxTrustBatch({ workspaceId, rootSessionId: sessionId, approvals: batch });
      runSandboxAutoSettle(workspaceId, sessionId);
    }
  };
  const reply = async (decision: SandboxDecision) => {
    if (!approval) return;
    await replyApproval(approval, decision, true);
  };
  const connectionFailed = status.isError || (effective && status.data?.connection.state !== "ready");
  const failure = snapshot.data?.failure ?? status.data?.connection.failure;
  const fault = latestSandboxFault(status.data ?? null);
  const faultKey = fault ? sandboxFaultKey(fault) : null;
  const visibleFault = faultKey !== null && faultKey !== dismissedFault ? fault : null;
  // 4.4：完全访问入口只在审批所属会话尚未完全访问、且本次不是黑名单命中时可用。
  // 高保 477:45188 起按钮固定保留，条件不满足时置灰而不是隐藏：黑名单审批即使开了完全访问
  // 也仍按 4.2 的规则逐条处理，让用户看见入口但不可点比直接消失更不容易误解。
  const approvalPermissionMode = approval && getPermissionMode ? getPermissionMode(approval.sessionID) : "default";
  const canOfferFullAccess =
    approval !== undefined
    && approval.hitType !== "blacklist"
    && approvalPermissionMode !== "full"
    && !!onEnableFullAccess;
  const actionsDisabled = busy || connectionFailed;
  // 高保 477:45188（沙箱操作审批）与提问、权限面板同一位置：输入条上方的全宽面板（圆角 16、白底、浅蓝描边与蓝色投影）。
  // 标题条浅蓝 56 高，正文「操作/路径/进程」三行，操作行右对齐；收起只折正文，标题条与收起按钮保留（与权限面板同款）。
  const approvalPanel = approval ? (
    <div
      data-testid="sandbox-approval-panel"
      className="absolute bottom-0 z-10 w-full overflow-hidden rounded-[16px] border border-[#BBE5FF] bg-[var(--mw-surface)] shadow-[0_12px_20px_0_rgba(159,179,216,0.4)] dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-composer-shell)] dark:shadow-[0_12px_28px_0_rgba(0,0,0,0.6)]"
    >
      <div className="flex items-center justify-between gap-4 bg-[var(--mw-panel-header-bg)] px-6 py-4 dark:bg-[var(--mw-composer-shell)]">
        <div className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">{t("sandbox.approval")}
          {visiblePending.length > 1 && <span className="ml-2 text-[12px]">{t("sandbox.pending_count", { count: visiblePending.length })}</span>}
        </div>
        <Tooltip>
          <TooltipTrigger render={(
            <button
              type="button"
              onClick={() => setApprovalCollapsed((prev) => !prev)}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded text-[var(--mw-gray-3)] hover:bg-black/5"
              aria-label={approvalCollapsed ? t("session.permission_expand") : t("session.permission_collapse")}
            />
          )}>
            <ChevronDown size={16} className={`transition-transform ${approvalCollapsed ? "rotate-180" : ""}`} />
          </TooltipTrigger>
          <TooltipContent>
            {approvalCollapsed ? t("session.permission_expand") : t("session.permission_collapse")}
          </TooltipContent>
        </Tooltip>
      </div>
      {approvalCollapsed ? null : <div data-testid="sandbox-approval-body" className="flex flex-col gap-6 p-6">
        <div data-testid="sandbox-approval-rows" className="flex flex-col gap-2">
          <ApprovalRow label={t("sandbox.operation")} value={approval.operation} />
          <ApprovalRow label={t("sandbox.path")} value={approval.path} />
          {approval.dstPath ? <ApprovalRow label={t("sandbox.destination")} value={approval.dstPath} /> : null}
          <ApprovalRow label={t("sandbox.process")} value={`${approval.process.processName} (${approval.process.processId})`} />
        </div>
        {(snapshot.isError || recovery.isError) && <p role="alert" className="text-[12px] leading-5 text-[var(--mw-error)]">{t("sandbox.refresh_failed")}</p>}
        {connectionFailed && <p role="alert" className="text-[12px] leading-5 text-[var(--mw-error)]">{t("sandbox.connection_failed")}</p>}
        {actionError && <p role="alert" className="text-[12px] leading-5 text-[var(--mw-error)]">{actionError}</p>}
        {failure && <details className="text-[12px] leading-5 text-[var(--mw-gray-3)]"><summary>{t("errors.diagnostics.details")}</summary><p>{[failure.stage, failure.reason, failure.outcome, failure.message].filter(Boolean).join(" / ")}</p></details>}
        {busy && <p role="status" className="text-[12px] leading-5 text-[var(--mw-gray-3)]">{t("sandbox.submitting")}</p>}
        {visiblePending.length > 1 && <p className="text-[12px] leading-5 text-[var(--mw-gray-3)]">{t("sandbox.batch_note", { count: visiblePending.length })}</p>}
        <div className="flex flex-wrap items-center justify-end gap-4">
          <ApprovalButton tone="danger" label={t("sandbox.deny")} hint={t("sandbox.deny_hint")} disabled={actionsDisabled} onClick={() => void perform(() => reply("deny"))} />
          <ApprovalButton label={t("sandbox.once")} hint={t("sandbox.once_hint")} disabled={actionsDisabled} onClick={() => void perform(() => reply("trustOnce"))} />
          <ApprovalButton label={t("sandbox.trust_file")} hint={t("sandbox.trust_file_hint")} disabled={actionsDisabled} onClick={() => void perform(() => reply("trustFile"))} />
          <ApprovalButton label={t("sandbox.trust_dir")} hint={t("sandbox.trust_dir_hint")} disabled={actionsDisabled} onClick={() => void perform(() => reply("trustDir"))} />
          <ApprovalButton
            tone="warning"
            label={t("sandbox.enable_full_access")}
            hint={<FullAccessNotesCard sandboxActive={effective} />}
            hintVariant="notes"
            hintClassName="block w-[252px] p-3 text-left"
            disabled={actionsDisabled || !canOfferFullAccess}
            onClick={() => setFullAccessRequest({ sessionId: approval.sessionID, approval })}
          />
        </div>
      </div>}
    </div>
  ) : null;
  // 关闭沙箱只此一条路径（异常卡片用）：写 enabled=false；若需换引擎进程，保存后重启托管引擎。
  const disableSandbox = () => {
    if (!client || !status.data) return;
    const runningTaskCount = countRunningSandboxTasks();
    setConfirmation({
      description: t("sandbox.disable_confirm"),
      // 已经生效为“关”时不需要重启引擎，也就不必提示任务会被打断。
      runningTaskCount: status.data.effective === true ? runningTaskCount : 0,
      action: async () => {
        const result = await client.sandbox.saveEnabled(false);
        await status.refetch().catch(() => undefined);
        // PRD 4.4：用户主动关闭沙箱成功后，该异常卡片自动移除（重启前服务仍可能报同类异常，按 key 收起）。
        if (faultKey !== null) setDismissedFault(faultKey);
        if (!result.restartRequired) {
          toast.success(t("sandbox.saved"));
          return;
        }
        try {
          await restartSandboxEngine();
        } catch {
          toast.error(t("sandbox.restart_failed"));
          return;
        }
        const applied = await waitForSandboxEngineApplied(client, false);
        await status.refetch().catch(() => undefined);
        if (applied) toast.success(t("sandbox.saved_applied"));
        else toast.info(t("sandbox.saved_restart"));
      },
    });
  };
  return <SandboxContext.Provider value={{ approvalPanel, fault: visibleFault,
    dismissFault: () => { if (faultKey !== null) setDismissedFault(faultKey); }, disableSandbox,
    protectionActive: effective }}>
    {children}
    <AlertDialog open={!!confirmation} onOpenChange={value => { if (!value && !busy) setConfirmation(null); }}>
      <AlertDialogContent><AlertDialogTitle>{t("sandbox.confirm_action")}</AlertDialogTitle>
        <AlertDialogDescription className="break-all">
          {confirmation?.description}
          {confirmation?.runningTaskCount ? (
            <span className="mt-2 block text-[var(--mw-error)]">
              {t("sandbox.restart_busy", { count: confirmation.runningTaskCount })}
            </span>
          ) : null}
        </AlertDialogDescription>
        <div className="flex justify-end gap-2">
          <Button disabled={busy} variant="outline" onClick={() => setConfirmation(null)}>{t("common.cancel")}</Button>
          <Button disabled={busy} onClick={() => {
            if (!confirmation) return;
            const action = confirmation.action;
            setConfirmation(null);
            void perform(action);
          }}>{t("sandbox.confirm_action")}</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
    <FullAccessConfirmDialog
      open={fullAccessRequest !== null}
      onOpenChange={(open) => { if (!open) setFullAccessRequest(null); }}
      sandboxActive={effective}
      onConfirm={() => {
        const request = fullAccessRequest;
        setFullAccessRequest(null);
        if (!request) return;
        void (async () => {
          // SRS 4.4：确认开启后，眼前这条审批按「允许一次」结算 —— 用户已明确看过它并同意
          // 放行，与 hitType 无关（来源缺失时完全访问档的后台结算不认它，卡片会一直留到超时）。
          // 顺序不能颠倒：切档会立刻触发宿主自动结算，同一审批会被再提交一次（inactive）。
          await perform(() => replyApproval(request.approval, "trustOnce", false));
          try {
            await onEnableFullAccess?.(request.sessionId);
          } catch (error) {
            console.warn("[sandbox] 开启完全访问失败:", error);
          }
        })();
      }}
    />
  </SandboxContext.Provider>;
}
