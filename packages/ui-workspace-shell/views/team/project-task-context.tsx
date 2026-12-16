import { isArchivedTask } from "./task-history";
import { allProjectIssues } from "./project-issues";
import {taskRequirementsBody} from "./project-requirements";
import { CollapsibleMessage } from "./collapsible-message";
import { useState } from "react";
import { ProjectStart } from "./project-planning";
import { useTeamPeople } from "./tasks";
import { useNavigate } from "react-router-dom";
import type { Issue } from "@multica/core/types";
import { teamApi, text, useTeam, useTeamQuery } from "./client";
import { Action, Failure } from "./ui";
import { FileButton } from "./task-files";
import { useBlueprintRunInput } from "./blueprint-run-input";
import { GitBranch, Pencil } from "lucide-react";
export function deliverableVersion(filename:string, sequence:number) {
  return filename.match(/[_ -]v(\d+(?:\.\d+)*)(?=\.[^.]+$|$)/i)?.[1] ?? String(sequence);
}
export function useTaskProjectContext(issue: Issue | undefined, enabled: boolean) {
  const projectId = issue?.project_id;
  const issueId = issue?.id || "";
  enabled = enabled && !!projectId;
  const live=useTeamQuery(["issues","project",projectId],()=>allProjectIssues(projectId!),enabled);
  const state = useTeamQuery(
    ["blueprint", projectId, "start"],
    () => teamApi.getProjectStartState(projectId!),
    enabled,
  );
  const versions = useTeamQuery(
    ["blueprint", projectId, "versions"],
    () => teamApi.listBlueprintVersions(projectId!),
    enabled,
  );
  const runInput = useBlueprintRunInput(issueId, enabled);
  const materials = runInput.data?.materials ?? [];
  const graph = versions.data?.versions[0]?.graph,
    node = graph?.nodes.find((n) => n.issue_id === issueId),
    inputs = graph?.edges.filter((e) => e.to === node?.id) || [];
  const upstream = inputs.map(edge => {
    const source = graph?.nodes.find(n => n.id === edge.from);
    const task = live.data?.find(i => i.id === source?.issue_id);
    return {id:edge.from, title:task?.title || source?.title, task, handoff:edge.handoff};
  });
  const downstream = (state.data?.items || []).filter(i => i.predecessor_ids.includes(issueId));
  const prerequisites = !inputs.length || !live.data ? null : upstream.every(({task})=>task?.status==="done") ? "ready" : "waiting";
  return { live, state, versions, runInput, materials, upstream, downstream, prerequisites, node };
}

export function TaskProjectContext({ issue, data, openBlueprint }: {
  issue: Issue;
  data: ReturnType<typeof useTaskProjectContext>;
  openBlueprint: () => void;
}) {
  const [handoff, setHandoff] = useState(false);
  const people = useTeamPeople();
  const { workspace } = useTeam();
  const navigate = useNavigate();
  const {live,state,versions,runInput,materials,upstream,downstream,node} = data;
  const openTask=(id:string)=>navigate(`/team/${workspace.slug}/issue/${id}?project=${issue.project_id}&section=tasks`,{state:{taskIds:live.data?.map(i=>i.id)}});
  if (!node && !runInput.data?.runId) return <Failure error={versions.error || runInput.error}/>;
  return (
    <section className="v4-task-deliverables project-task-context" aria-label="项目交付关系">
      <header><GitBranch size={15}/><strong>上下游依赖与输入材料</strong>
        <small>{upstream.length} 个前置 · {materials.length} 份上游产出 · {downstream.length} 个下游等待</small>
        <button type="button" onClick={openBlueprint}>在蓝图中定位 →</button>
      </header>
      {upstream.length>0 && <section className="project-task-handoff" data-kind="upstream"><h3>直接前置依赖</h3>
        <ul>{upstream.map(({id, title, task, handoff}) =>
          <li key={id} data-ready={task?.status==="done"}><div>
            {task ? <button type="button" onClick={()=>openTask(task.id)}>{title}</button> : <strong>{title}</strong>}
            {handoff && <small>要求：{handoff}</small>}</div>
            <small className="v4-lineage-tag">{!live.data ? "正在读取" : !task ? "前置任务不可见" : task.status === "done" ? "✓ 已满足" : "等待前置交付"}</small>
          </li>)}</ul>
      </section>}
      {(materials.length > 0 || runInput.data?.runId) && <section className="project-task-handoff" data-kind="materials">
        <h3>上游任务有效产出材料（含跨级前序任务）</h3>
        <ul>{materials.map(file => {
          const source = live.data?.find(task=>task.id===file.issueId);
          return <li key={file.id}><div>
            <div className="v4-lineage-file"><FileButton file={{id: file.id, filename: file.name}}/><small>v{deliverableVersion(file.name,file.version)}</small></div>
            <small>来自 <button type="button" onClick={() => openTask(file.issueId)}>#{file.number} {file.title}</button>
              （{file.depth === 1 ? "直接上游" : `${file.depth} 级前序`}{source?.assignee_id ? ` · ${people.name(source.assignee_id)}` : ""}）</small>
          </div>{runInput.data?.runId && <small className="v4-lineage-tag" title={runInput.data.version ? `使用蓝图 V${runInput.data.version}` : undefined}>锁定版本</small>}</li>
        })}</ul>
        {!materials.length && <p>暂无可用的上游产出</p>}
      </section>}
      <Failure error={live.error || runInput.error}/>
      <Failure error={state.error || versions.error} />
      {!!issue.project_id && (downstream.length > 0 || issue.status === "done") && (
        <section className="project-task-handoff" data-kind="downstream">
          <h3>正在等待本任务的下游节点</h3>
          {downstream.length > 0 ? <>
            <ul>{downstream.map(i => (
              <li key={i.issue_id}>
                <div><button type="button" onClick={() => openTask(i.issue_id)}>{live.data?.find(task => task.id === i.issue_id)?.number ? `#${live.data?.find(task => task.id === i.issue_id)?.number} ` : ""}{i.title}</button>
                <small>执行者：{people.name(i.assignee_id || null)} · {i.reason || "等待交付"}</small></div>
              </li>
            ))}</ul>
            {issue.status === "done" && <Action onClick={() => setHandoff(true)}>{text("project.viewHandoff")}</Action>}
          </> : state.data && <p>{text("project.noDownstream")}</p>}
        </section>
      )}
      {handoff && issue.project_id && (
        <ProjectStart
          project={{ id: issue.project_id }}
          predecessorId={issue.id}
          onClose={() => setHandoff(false)}
        />
      )}
    </section>
  );
}

export function TaskRequirements({ issue, onEdit }: { issue: Issue; onEdit: () => void }) {
  const topics = useTeamQuery(["topics", "issue", issue.id], () =>
    teamApi.listIssueProjectTopics(issue.id), !isArchivedTask(issue),
  );
  const content = taskRequirementsBody(
    issue.description || "",
    (topics.data?.topics || []).flatMap((topic) =>
      topic.adopted_versions.map((v) => v.content),
    ),
  );
  if (!content) {
    return <button type="button" className="v3-issue-description-empty" aria-label="编辑任务描述" onClick={onEdit}>
      <Pencil size={15}/>添加描述…
    </button>;
  }
  return <>
    <CollapsibleMessage content={content}/>
    <button type="button" className="v3-issue-description-edit" aria-label="编辑任务描述" onClick={onEdit}><Pencil size={14}/></button>
  </>;
}
