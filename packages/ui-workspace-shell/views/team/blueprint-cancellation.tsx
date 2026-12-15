import { useState } from "react";
import { z } from "zod";
import { request } from "../workbench/api";
import { useTeam, useTeamAction, useTeamQuery } from "./client";
import { Action, Failure, Modal } from "./ui";

const ok = z.object({ok: z.literal(true)});
const availability = z.object({action: z.enum(["", "request", "direct", "pending"])});
const pendingRequests = z.array(z.object({
  id: z.string(),
  issueId: z.string(),
  title: z.string(),
  version: z.number(),
  downstreamCount: z.number(),
}));
const decisions = {
  reconnect: "移出节点并重连上下游",
  skip: "确认跳过放行下游",
  cascade: "连同下游一并取消",
} as const;
type Decision = keyof typeof decisions;

export function TaskCancellation({id}: {id: string}) {
  const {workspace} = useTeam();
  const path = "/issue-cancellation/" + id;
  const state = useTeamQuery(["issue-cancellation", id], () => request(workspace.id, path, availability));
  const [choice, setChoice] = useState<"request" | "direct" | null>(null);
  const apply = useTeamAction(async (action: "request" | "direct") => {
    await request(workspace.id, path, ok, {action});
    setChoice(null);
  });
  const action = state.data?.action;
  if (action === "pending") return <span role="status">已申请取消 · 等待项目负责人裁决</span>;
  if (action !== "request" && action !== "direct" && !choice) return null;
  const title = choice === "request" ? "申请取消任务" : "取消任务";
  return <>
    {(action === "request" || action === "direct") && <Action onClick={() => {
      apply.reset();
      setChoice(action);
    }}>{action === "request" ? "申请取消任务" : "取消任务"}</Action>}
    {choice && <Modal title={title} onClose={() => !apply.isPending && setChoice(null)}>
      <p>{choice === "request" ? "该任务有下游依赖。申请提交后，项目负责人将在施工蓝图中裁决。"
        : "任务将移至已取消，并保留已有的交付和讨论记录。"}</p>
      <Failure error={apply.error}/>
      <div className="team-actions">
        <Action disabled={apply.isPending} onClick={() => setChoice(null)}>返回</Action>
        <Action primary disabled={apply.isPending || action !== choice} onClick={() => apply.mutate(choice)}>
          {choice === "request" ? "提交取消申请" : "确认取消任务"}
        </Action>
      </div>
    </Modal>}
  </>;
}

export function BlueprintCancellations({projectId, focusIssue}: {projectId: string; focusIssue?: string | null}) {
  const {workspace} = useTeam();
  const pending = useTeamQuery(["blueprint", projectId, "cancellations"], () =>
    request(workspace.id, "/project-cancellations/" + projectId, pendingRequests));
  const [selection, setSelection] = useState<{id: string; version: number} | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const rows = pending.data ?? [];
  const selected = rows.find(row => row.id === selection?.id);
  const apply = useTeamAction(async (input: {issueId: string; requestId: string; version: number; action: Decision}) => {
    await request(workspace.id, "/issue-cancellation/" + input.issueId, ok, input);
    setSelection(null);
    setDecision(null);
  });
  if (!rows.length) return <Failure error={pending.error} retry={() => void pending.refetch()}/>;
  return <div className="project-notice">
    <strong>取消申请待裁决</strong>
    {rows.map(row => <div className="team-actions" key={row.id}>
      <span>{row.title} · {row.downstreamCount} 项下游任务</span>
      <Action primary={row.issueId === focusIssue} onClick={() => {
        apply.reset();
        setDecision(null);
        setSelection({id: row.id, version: row.version});
      }}>裁决取消申请</Action>
    </div>)}
    {selected && selection && <Modal title="裁决蓝图任务取消" onClose={() => !apply.isPending && setSelection(null)}>
      <p>{selected.title} · 施工蓝图 V{selected.version} · {selected.downstreamCount} 项下游任务</p>
      {Object.entries(decisions).map(([value, label]) => <label key={value} style={{display: "block"}}>
        <input type="radio" name="blueprint-cancellation-decision" value={value} checked={decision === value}
          disabled={apply.isPending} onChange={() => setDecision(value as Decision)}/> {label}
      </label>)}
      {selected.version !== selection.version && <p role="status">施工蓝图版本已变更，请重新打开裁决。</p>}
      <Failure error={apply.error}/>
      <div className="team-actions">
        <Action disabled={apply.isPending} onClick={() => setSelection(null)}>返回</Action>
        <Action primary disabled={!decision || apply.isPending || selected.version !== selection.version}
          onClick={() => decision && apply.mutate({
            issueId: selected.issueId, requestId: selection.id, version: selection.version, action: decision,
          })}>确认裁决</Action>
      </div>
    </Modal>}
  </div>;
}
