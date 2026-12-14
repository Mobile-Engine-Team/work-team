import { useState } from "react";
import type { Issue } from "@multica/core/types";
import { useTeamAction } from "./client";
import { Action, Failure, Field, Modal, Textarea } from "./ui";

export function TaskBlockReasonField({ value, onChange, disabled }: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return <Field label="阻塞原因">
    <Textarea rows={2} placeholder="说明阻塞原因" required maxLength={2000} value={value}
      onChange={event => onChange(event.target.value)} disabled={disabled}/>
  </Field>;
}

export function taskBlockReason(issue: Pick<Issue, "status" | "assignee_id" | "metadata">) {
  if (issue.status !== "blocked") return "";
  const { block_reason, departed_executor, departure_reason } = issue.metadata;
  if (typeof block_reason === "string") return block_reason;
  return issue.assignee_id === departed_executor && typeof departure_reason === "string"
    ? departure_reason
    : "";
}

export function TaskBlockReasonDialog({ onClose, onSave }: {
  onClose: () => void;
  onSave: (reason: string) => Promise<unknown>;
}) {
  const [reason, setReason] = useState("");
  const save = useTeamAction(async () => {
    await onSave(reason.trim());
    onClose();
  });
  const close = () => { if (!save.isPending) onClose(); };

  return <Modal title="标记为已阻塞" onClose={close}>
    <form onSubmit={event => { event.preventDefault(); if (reason.trim() && !save.isPending) save.mutate(); }}>
      <TaskBlockReasonField value={reason} onChange={setReason} disabled={save.isPending}/>
      <Failure error={save.error}/>
      <div className="team-form-actions">
        <Action type="button" onClick={close} disabled={save.isPending}>取消</Action>
        <Action type="submit" primary disabled={!reason.trim() || save.isPending}>确认阻塞</Action>
      </div>
    </form>
  </Modal>;
}
