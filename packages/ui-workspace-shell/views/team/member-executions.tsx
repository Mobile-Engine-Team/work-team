import { useState } from "react";
import type { AgentTask, TimelineEntry } from "@multica/core/types";
import { text } from "./client";
import { isActiveRun } from "./relations";
import { executionGroups } from "./timeline-presentation";
import { Progress } from "./progress";
import {executionErrorMessage} from "./execution-error";

export function CommentExecution({run,name}: {run:AgentTask;name?:string}) {
  const duration=run.started_at && run.completed_at ? (Date.parse(run.completed_at)-Date.parse(run.started_at))/1000 : null;
  const phases=[
    {label:"请求已接收",at:run.created_at},
    ...(run.started_at ? [{label:"开始执行",at:run.started_at}] : []),
    ...(run.completed_at ? [{label:text(`status.${run.status}`),at:run.completed_at}] : []),
  ];
  return <details className="v3-comment-execution" data-status={run.status}>
    <summary><Progress active={isActiveRun(run)}>{name && <strong>{name} · </strong>}{text(`status.${run.status}`)}{duration!==null && Number.isFinite(duration) && duration>=0 && ` · ${duration.toFixed(1)} 秒`}</Progress></summary>
    <ol>{phases.map((phase,index)=><li key={index}><span>{phase.label}</span><time dateTime={phase.at}>{new Date(phase.at).toLocaleTimeString([], {hour12:false})}</time></li>)}</ol>
    {run.error && <p role="status">{executionErrorMessage(run.error)}</p>}
  </details>;
}

export function MemberExecutions({
  entry,
  runs,
  name,
}: {
  entry: TimelineEntry;
  runs: AgentTask[];
  name: (id: string | null) => string;
}) {
  const { members } = executionGroups(entry, runs);
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  const needsAttention = members.some(
    (r) => isActiveRun(r) || r.status === "failed",
  );
  // Keep an automatically opened live group open when its last run finishes.
  if (needsAttention && !wasOpen) setWasOpen(true);
  const open = expanded ?? (needsAttention || wasOpen);
  const counts = new Map<string, number>();
  for (const run of members)
    counts.set(run.status, (counts.get(run.status) || 0) + 1);
  const rows = members.map((run) => (
    <CommentExecution key={run.id} run={run} name={name(run.agent_id)}/>
  ));
  return (
    <>
      {members.length === 1 ? (
        <div
          className="team-member-execution-single"
          aria-label={text("memberExecutions")}
        >
          {rows}
        </div>
      ) : members.length > 1 ? (
        <details className="team-member-executions" open={open}>
          <summary
            onClick={(event) => {
              event.preventDefault();
              setExpanded(!open);
            }}
          >
            {text("memberExecutions")} · {members.length} ·{" "}
            {[...counts]
              .map(([status, count]) => `${text(`status.${status}`)} ${count}`)
              .join(" / ")}
          </summary>
          {rows}
        </details>
      ) : null}
    </>
  );
}
