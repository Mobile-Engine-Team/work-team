import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeftRight, ArrowUpRight, Bot, Check, ChevronDown, Circle, CircleDashed, Flag, Folder, ListTodo, MessageSquare, Tag, UserRound } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { resolveTaskDraftAgentId, suppressRunForAssignee, waitForTaskDraft } from "../team/assignee-run";
import { teamApi, useTeam, useTeamAction, useTeamQuery } from "../team/client";
import { DraftSchema, type TeamDraft } from "../team/draft";
import { ensureAgentAuth } from "../team/model-auth";
import { UploadFiles } from "../team/task-files";
import { TaskBlockReasonField } from "../team/task-block-reason";
import { useStatuses, useTeamPeople } from "../team/tasks";
import { Avatar, Failure, Picker, SearchPicker } from "../team/ui";

export function CreationTabs({ task, change }: { task: boolean; change: (task: boolean) => void }) {
  const select = (next: boolean) => {
    change(next);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`.wb-home-tabs [role=tab][aria-selected=true]`)?.focus());
  };
  const onKeyDown = (event: KeyboardEvent, current: boolean) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    select(event.key === "Home" ? false : event.key === "End" ? true : !current);
  };
  return <div role="tablist" aria-label="新建类型" className="wb-home-tabs" data-guide-target="tabs">
    <button id="wb-new-chat-tab" type="button" role="tab" aria-controls="wb-new-chat-panel" aria-selected={!task} tabIndex={task ? -1 : 0}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); change(false); }}
      onKeyDown={e => onKeyDown(e, false)}><MessageSquare size={15} />会话</button>
    <button id="wb-new-task-tab" type="button" role="tab" aria-controls="wb-new-task-panel" aria-selected={task} tabIndex={task ? 0 : -1}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); change(true); }}
      onKeyDown={e => onKeyDown(e, true)}><ListTodo size={15} />任务</button>
  </div>;
}

const suggestedLabels = ["需求", "设计", "研发", "缺陷", "文档"];
const priorities = [ ["none", "无优先级"], ["low", "低"], ["medium", "中"], ["high", "高"], ["urgent", "紧急"] ].map(([value, label]) => ({value, label}));
function Labels({ value, update, disabled }: { value: string; update: (value: string) => void; disabled: boolean }) {
  const catalog = useTeamQuery(["labels"], () => teamApi.listLabels());
  const [search, setSearch] = useState("");
  const selected = value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const labels = [...new Set([...suggestedLabels, ...(catalog.data?.labels || []).map(l => l.name), ...selected])].filter(label => label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  return <Popover onOpenChange={open => { if (!open) setSearch(""); }}>
    <PopoverTrigger type="button" aria-label="任务标签" disabled={disabled} className="team-select-trigger wb-task-label-trigger"><Tag size={14} /><span>{selected.join("、") || "无标签"}</span><ChevronDown size={12} /></PopoverTrigger>
    <PopoverContent align="start" className="wb-task-label-popup" aria-label="选择标签">
      <input className="team-search-input" aria-label="搜索标签" placeholder="搜索标签…" value={search} onChange={e => setSearch(e.target.value)} />
      <div className="wb-task-label-options">{labels.map(label => <label key={label}>
        <input type="checkbox" checked={selected.includes(label)} onChange={e => update((e.target.checked ? [...selected, label] : selected.filter(l => l !== label)).join(","))} />
        <span>{label}</span>
      </label>)}{!labels.length && <small>没有匹配标签</small>}</div>
      <Failure error={catalog.error} retry={() => void catalog.refetch()} />
    </PopoverContent>
  </Popover>;
}

function fallbackTitle(prompt: string) {
  return Array.from(prompt.split("\n").find((line) => line.trim())?.trim() || "新任务").slice(0, 40).join("");
}

export function WorkbenchTaskComposer({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { workspace, user } = useTeam();
  const people = useTeamPeople();
  const statuses = useStatuses();
  const projects = useTeamQuery(["projects"], () => teamApi.listProjects());
  const draftKey = `mw:home-task:${workspace.id}:${user.id}`;
  const modeKey = `mw:home-task-mode:${user.id}`;
  const [draft, setDraft] = useState(() => {
    const defaults = { status: "todo" };
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey) || "{}");
      // Agent mode is one-shot now; never resume a half-finished draft review.
      const mode = localStorage.getItem(modeKey) === "agent" ? "agent" : "manual";
      return DraftSchema.parse({
        ...defaults,
        ...saved,
        mode,
        ...(mode === "agent" ? { generated: false, draftConfirmed: false, draftRequestID: undefined, appliedDraftRequestID: undefined } : {}),
      });
    } catch { return DraftSchema.parse(defaults); }
  });
  const draftRef = useRef(draft);
  const update = (patch: Partial<TeamDraft>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    try { sessionStorage.setItem(draftKey, JSON.stringify(DraftSchema.parse(next))); } catch { /* Application state still preserves the draft. */ }
  };
  const [uploading, setUploading] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const card = useRef<HTMLElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const description = useRef<HTMLTextAreaElement>(null);
  const requirements = useId();
  const agentMode = draft.mode === "agent";
  const blocked = !agentMode && draft.status === "blocked";
  const executors: { value: string; label: string; disabled?: boolean }[] = people.assigneeOptions.filter(option => /^(agent|squad):/.test(option.value));
  const executor = executors.find(option => option.value === draft.draftAgentID) || executors.find(option => !option.disabled);
  const saving = useRef(false);
  const create = useTeamAction(async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      if (agentMode) {
        const prompt = (draft.draftPrompt || draft.description).trim();
        const choice = executor!.value;
        const leader = choice.startsWith("squad:")
          ? people.squads.data?.find((s) => s.id === choice.slice(6))?.leader_id
          : choice.startsWith("agent:")
            ? choice.slice(6)
            : choice;
        if (leader && leader !== "work" && !people.agents.data?.some((a) => a.id === leader && a.system_key === "mobilework")) {
          await ensureAgentAuth(leader, user.id, workspace.id);
        }
        const pending = await teamApi.generateTaskDraft({
          request_id: crypto.randomUUID(),
          agent_id: resolveTaskDraftAgentId(choice, people.agents.data),
          prompt,
          project_id: draft.projectID || undefined,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        const generated = await waitForTaskDraft(pending.id);
        if (generated.status !== "succeeded" || !generated.draft) {
          throw new Error(generated.error || "智能体创建失败，请重试");
        }
        const [assignee_type, assignee_id] = choice.split(":");
        const issue = await teamApi.createIssue({
          title: generated.draft.title.trim() || fallbackTitle(prompt),
          description: generated.draft.description.trim() || prompt,
          status: "todo",
          priority: "none",
          project_id: draft.projectID || undefined,
          attachment_ids: draft.files.map((f) => f.id),
          ...(generated.draft.due_date && { due_date: generated.draft.due_date }),
          ...((assignee_type === "agent" || assignee_type === "squad") && { assignee_type, assignee_id }),
          suppress_run: suppressRunForAssignee(assignee_type),
        });
        try { sessionStorage.removeItem(draftKey); } catch { /* The saved task is authoritative. */ }
        onCreated(issue.id);
        return;
      }
      const [assignee_type, assignee_id] = draft.owner.split(":");
      const issue = await teamApi.createIssue({
        title: draft.title.trim(),
        description: draft.description.trim(),
        status: draft.status,
        ...(blocked && { block_reason: draft.blockReason.trim() }),
        priority: draft.priority,
        project_id: draft.projectID || undefined,
        attachment_ids: draft.files.map((f) => f.id),
        ...(draft.dueDate && { due_date: draft.dueDate }),
        ...{label_names: draft.labels.split(/[,，]/).map((s) => s.trim()).filter(Boolean)},
        ...((assignee_type === "member" || assignee_type === "agent" || assignee_type === "squad") && { assignee_type, assignee_id }),
        suppress_run: suppressRunForAssignee(assignee_type),
      });
      try { sessionStorage.removeItem(draftKey); } catch { /* The saved task is authoritative. */ }
      onCreated(issue.id);
    } finally { saving.current = false; }
  });
  const busy = uploading || create.isPending;
  const promptReady = !!(draft.draftPrompt || draft.description).trim();
  const canSubmit = !busy && !uploadFailed && (agentMode
    ? promptReady && !!executor && !executor.disabled
    : !!draft.title.trim() && (!blocked || !!draft.blockReason.trim()));
  useEffect(() => { (agentMode ? description.current : title.current)?.focus(); }, [agentMode]);
  const switchMode = () => {
    const mode = agentMode ? "manual" : "agent";
    update({ mode, generated: false, draftConfirmed: false, draftRequestID: undefined, appliedDraftRequestID: undefined });
    try { localStorage.setItem(modeKey, mode); } catch { /* Continue with the current selection. */ }
  };
  const footerHint = !agentMode
    ? "创建后可在任务看板中跟进"
    : create.isPending
      ? `正在由 ${executor?.label || "智能体"} 起草并创建…`
      : `点击后由 ${executor?.label || "所选智能体"} 起草并创建任务`;
  const submitLabel = create.isPending ? "正在创建…" : "创建任务";
  const statusIcon: ReactNode = draft.status === "backlog" ? <CircleDashed size={14} /> : draft.status === "done" ? <Check size={14} /> : <Circle size={14} />;
  return <section ref={card} className="wb-home-task" aria-label="新建任务">
    <header>
      <CreationTabs task change={task => { if (!task && !busy) onClose(); }} />
      <div className="wb-task-header-actions">
        <div className="wb-task-creator"><span>创建者</span><Avatar name={user.name} /><strong>{user.name}</strong></div>
        <button type="button" className="wb-task-mode" disabled={busy} title={agentMode ? "切换到手动" : "切换到智能体"} aria-label={agentMode ? "切换到手动" : "切换到智能体"} onClick={switchMode}><ArrowLeftRight size={15} />{agentMode ? "智能体" : "手动"}</button>
      </div>
    </header>
    <form id="wb-new-task-panel" role="tabpanel" aria-labelledby="wb-new-task-tab" onSubmit={e => { e.preventDefault(); if (canSubmit) create.mutate(); }} onKeyDown={e => {
      if (e.defaultPrevented || e.repeat || e.nativeEvent.isComposing || e.key !== "Enter" || e.target instanceof HTMLButtonElement) return;
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); if (canSubmit) create.mutate(); }
      else if (e.target === title.current) e.preventDefault();
    }}>
      <div className="wb-task-content">
        {agentMode ? <>
          <label className="wb-task-title" htmlFor={requirements}>描述任务需求</label>
          <p id={`${requirements}-hint`} className="wb-task-agent-hint">写好需求后直接创建，智能体会起草并创建任务。</p>
          <textarea ref={description} id={requirements} aria-describedby={`${requirements}-hint`} aria-label="任务需求" placeholder="告诉智能体要做什么、期望怎样的结果…" maxLength={12000} value={draft.draftPrompt || draft.description} disabled={create.isPending} onChange={e => update({ draftPrompt: e.target.value, description: e.target.value, generated: false })} />
        </> : <>
          <input ref={title} className="wb-task-title" aria-label="任务标题" placeholder="用一句话概括任务" maxLength={500} value={draft.title} disabled={create.isPending} onChange={e => update({ title: e.target.value })} />
          <textarea ref={description} id={requirements} aria-label="任务补充说明" placeholder="补充背景、具体要求或期望结果…" maxLength={12000} value={draft.description} disabled={create.isPending} onChange={e => update({ description: e.target.value })} />
        </>}
        <UploadFiles presentation="task-composer" dropTarget={card} disabled={create.isPending} files={draft.files} onChange={files => update({ files })} onPendingChange={setUploading} onFailureChange={setUploadFailed} />
      </div>
      <div className="wb-task-properties" aria-label={agentMode ? "起草设置" : "任务属性"}>
        {agentMode ? <SearchPicker icon={<Bot size={14} />} label="选择智能体或小队" searchLabel="搜索智能体或小队" value={executor?.value || ""} options={executors} onChange={draftAgentID => update({ draftAgentID, generated: false, draftRequestID: undefined, appliedDraftRequestID: undefined })} disabled={busy} /> : <>
          <Picker icon={statusIcon} label="任务状态" value={draft.status} options={statuses.options} onChange={status => update({ status })} disabled={busy} />
          <SearchPicker icon={<UserRound size={14} />} label="任务负责人" searchLabel="搜索负责人" value={draft.owner} options={people.assigneeOptions.map(o => o.value === "none" ? { ...o, label: "暂不分配" } : o)} onChange={owner => update({ owner })} disabled={busy} />
          <Picker icon={<Flag size={14} />} label="任务优先级" value={draft.priority} options={priorities} onChange={priority => update({ priority: priority as TeamDraft["priority"] })} disabled={busy} />
          <Labels value={draft.labels} update={labels => update({ labels })} disabled={busy} />
        </>}
        <SearchPicker icon={<Folder size={14} />} label="任务项目" value={draft.projectID} options={[
          { value: "", label: agentMode ? "关联项目（可选）" : "无项目" },
          ...(projects.data?.projects || []).map(p => ({ value: p.id, label: p.title })),
        ]} onChange={projectID => update({ projectID })} disabled={busy} />
      </div>
      {blocked && <div className="wb-task-block-reason">
        <TaskBlockReasonField value={draft.blockReason} onChange={blockReason => update({ blockReason })} disabled={busy}/>
      </div>}
      <Failure error={create.error || projects.error || statuses.catalog.error || people.members.error || people.agents.error || people.squads.error} />
      <footer className="wb-task-footer">
        <span><Check size={13} />{footerHint}</span>
        <div><kbd>⌘ / Ctrl ↵</kbd><button className="wb-task-submit" type="submit" disabled={!canSubmit}>{submitLabel}<ArrowUpRight size={16} /></button></div>
      </footer>
    </form>
  </section>;
}
