import { useEffect, useRef, useState } from "react";
import type { GuardApproval } from "@openwork/types/venusguard-approval";
import { maintainApprovalConnection } from "./connection";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { GuardApprovalDialog } from "./dialog";
import { GuardHttpError, guardRequest, replyGuardApproval, readApprovalStream, type GuardConnection } from "./transport";

/** 仅会话页面持有审批订阅；卸载会话即断开，由插件终结尚未回复的审批。 */
export function GuardApprovalHost({ sessionId, resolveConnection }: {
  sessionId: string;
  resolveConnection: () => Promise<GuardConnection>;
}) {
  const [pending, setPending] = useState<GuardApproval[]>([]);
  const [busy, setBusy] = useState(false);
  const replyRef = useRef<((approval: GuardApproval, decision: "allow" | "deny") => Promise<void>) | null>(null);
  const submitting = useRef(false);
  useEffect(() => {
    const lifetime = new AbortController();
    let connectionAbort: AbortController | undefined;
    const replies = new Map<string, { received: boolean; finish: (received: boolean) => void }>();
    const endReplies = () => { for (const reply of replies.values()) reply.finish(false); };
    const connect = () => {
      endReplies(); connectionAbort?.abort();
      const cycle = new AbortController();
      connectionAbort = cycle;
      const signal = AbortSignal.any([lifetime.signal, cycle.signal]);
      replyRef.current = null; setPending([]);
      void maintainApprovalConnection({
        signal,
        disconnected: () => {
          if (connectionAbort === cycle) { replyRef.current = null; endReplies(); if (!lifetime.signal.aborted) setPending([]); }
        },
        connect: async connected => {
          const stream = new AbortController();
          const streamSignal = AbortSignal.any([signal, stream.signal]);
          try {
            const connection = await resolveConnection();
            if (streamSignal.aborted) return;
            const deadline = setTimeout(() => stream.abort(), 10_000);
            let response: Response;
            try { response = await guardRequest(connection, `stream?approvalSession=${encodeURIComponent(sessionId)}`, streamSignal); }
            finally { clearTimeout(deadline); }
            connected();
            replyRef.current = async (approval, decision) => {
              const id = approval.approvalId;
              let complete: (received: boolean) => void = () => {};
              const terminal = new Promise<boolean>(resolve => { complete = resolve; });
              const reply = { received: false, finish(received: boolean) { this.received ||= received; complete(received); } };
              replies.set(id, reply);
              const deadline = setTimeout(() => reply.finish(false), Math.max(0, approval.expiresAt - Date.now()) + 1000);
              let warned = false;
              const warnUnknown = () => {
                if (!warned && !lifetime.signal.aborted) { warned = true; toast.error(t("guard_approval.failed")); }
              };
              try {
                try {
                  // POST 回显用户选择，不能用它推断操作已被允许；先注册等待，兼容 SSE 先到。
                  await replyGuardApproval(connection, id, decision, AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]));
                } catch (error) {
                  if (error instanceof GuardHttpError && error.status === 404) { reply.finish(false); return; }
                  if (!reply.received) warnUnknown();
                }
                if (!await terminal && !reply.received) warnUnknown();
              } finally {
                clearTimeout(deadline); replies.delete(id);
                if (!lifetime.signal.aborted && connectionAbort === cycle) setPending(items => items.filter(item => item.approvalId !== id));
              }
            };
            await readApprovalStream(response, event => {
              if (streamSignal.aborted) return;
              if (event.type === "approval.snapshot") setPending(event.data.filter(item => item.sessionId === sessionId));
              else if (event.data.sessionId === sessionId) {
                if (event.type === "approval.requested") setPending(items => [...items.filter(item => item.approvalId !== event.data.approvalId), event.data]);
                else {
                  setPending(items => items.filter(item => item.approvalId !== event.data.approvalId));
                  replies.get(event.data.approvalId)?.finish(true);
                  if (event.data.decision === "unavailable") toast.error(t("guard_approval.failed"), { id: `guard-approval-${event.data.approvalId}` });
                }
              }
            });
          } finally { stream.abort(); }
        },
      }).catch(error => { if (!signal.aborted) console.error("[venusguard-approval] recovery failed", error); });
    };
    connect();
    const onOnline = () => connect();
    window.addEventListener("online", onOnline);
    return () => {
      lifetime.abort(); connectionAbort?.abort(); endReplies(); replyRef.current = null;
      window.removeEventListener("online", onOnline);
    };
  }, [resolveConnection, sessionId]);
  const approval = pending[0];
  if (!approval) return null;
  return <GuardApprovalDialog key={approval.approvalId} approval={approval} busy={busy} onReply={decision => {
    if (submitting.current || !replyRef.current) return;
    submitting.current = true; setBusy(true);
    void replyRef.current(approval, decision).finally(() => { submitting.current = false; setBusy(false); });
  }} />;
}
