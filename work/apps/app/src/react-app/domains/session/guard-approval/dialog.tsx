import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import type { GuardApproval } from "@openwork/types/venusguard-approval";

export function GuardApprovalDialog({ approval, busy, onReply }: {
  approval: GuardApproval;
  busy: boolean;
  onReply: (decision: "allow" | "deny") => void;
}) {
  const rejectRef = useRef<HTMLButtonElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((approval.expiresAt - now) / 1000));
  const primary = approval.rules[0];
  if (!primary) return null;
  const color = primary.severity === "critical" ? "text-destructive" : primary.severity === "high" ? "text-[var(--mw-skill-accent-orange)]" : "text-[var(--mw-approval-caution)]";
  return <Dialog open disablePointerDismissal onOpenChange={(open, details) => {
    if (!open && details.reason === "escape-key") onReply("deny");
  }}>
    <DialogContent showCloseButton={false} initialFocus={rejectRef} onKeyDownCapture={event => {
      if (event.key === "Enter") event.preventDefault();
    }}>
      <div className="flex items-start justify-between gap-3">
        <DialogTitle>{t("guard_approval.title")}</DialogTitle>
        <span className="shrink-0 tabular-nums text-muted-foreground">{t("guard_approval.countdown", { seconds })}</span>
      </div>
      <div className="space-y-3 min-w-0">
        <p className={color}>{t(`guard_approval.${primary.severity}`)} · {primary.categoryZh}</p>
        <p className="break-words font-medium">{primary.ruleId} · {primary.nameZh}</p>
        <p className="text-muted-foreground">{approval.tool} · {t(`guard_approval.${approval.operation}`)}</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-xs">{approval.preview || t("guard_approval.no_preview")}</pre>
        {approval.rules.length > 1 && <div className="max-h-24 overflow-auto text-xs text-muted-foreground">
          <p>{t("guard_approval.additional")}</p>
          {approval.rules.slice(1).map(rule => <p key={rule.ruleId}>{rule.ruleId} · {rule.nameZh}</p>)}
        </div>}
      </div>
      <DialogDescription>{t("guard_approval.description")}</DialogDescription>
      <DialogFooter className="flex-row justify-end">
        <Button variant="outline" disabled={busy || seconds === 0} onClick={() => onReply("allow")}>{t("guard_approval.allow")}</Button>
        <Button ref={rejectRef} disabled={busy || seconds === 0} onClick={() => onReply("deny")}>{t("guard_approval.deny")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
