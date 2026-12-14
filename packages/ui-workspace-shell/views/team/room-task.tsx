import { useRef, useState } from "react";
import type { CreateIssueRequest } from "@multica/core/types";
import { ArrowLeftRight, Plus, Sparkles } from "lucide-react";
import { z } from "zod";
import { IDSchema, request } from "../workbench/api";
import { resolveTaskDraftAgentId, suppressRunForAssignee, waitForTaskDraft } from "./assignee-run";
import { teamApi, useTeam, useTeamAction, useTeamQuery } from "./client";
import { DraftSchema, type TeamDraft } from "./draft";
import { ensureAgentAuth } from "./model-auth";
import { TaskBlockReasonField } from "./task-block-reason";
import { TaskDate } from "./task-date";
import { UploadFiles } from "./task-files";
import { useStatuses, useTeamPeople } from "./tasks";
import { Action, Failure, Field, Input, Modal, Picker, SearchPicker, Textarea } from "./ui";

const priorities = ["none", "low", "medium", "high", "urgent"].map((value, index) => ({
  value, label: ["无优先级", "低", "中", "高", "紧急"][index],
}));

type TaskComposerProps = {
  title?: string;
  onClose: () => void;
  onCreated: (id: string, keepOpen: boolean) => void;
} & (
  | { message: string; description: string; projectID?: string | null; direct: boolean; initialOwner?: never }
  | { initialOwner: string; message?: never; description?: never; projectID?: never; direct?: never }
);

export function RoomTaskComposer({ message, title, description, projectID, direct, initialOwner, onClose, onCreated }: TaskComposerProps) {
  const { workspace, user } = useTeam();
  const people = useTeamPeople();
  const statuses = useStatuses();
  const projects = useTeamQuery(["projects"], () => teamApi.listProjects());
  const defaults = () => DraftSchema.parse({
    title,
    description,
    owner: initialOwner?.startsWith("member:") ? initialOwner : `member:${user.id}`,
    executor: initialOwner || "none",
    draftAgentID: initialOwner || "",
    projectID: projectID || "",
    status: "todo",
  });
  const [draft, setDraft] = useState(defaults);
  const [background, setBackground] = useState("");
  const [more, setMore] = useState(false);
  const [keepOpen, setKeepOpen] = useState(false);
  const [created, setCreated] = useState(false);
  const [validation, setValidation] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const requestID = useRef<string | null>(null);
  const saving = useRef(false);
  const update = (patch: Partial<TeamDraft>) => setDraft(current => ({ ...current, ...patch }));
  const agent = draft.mode === "agent";
  const blocked = !agent && draft.status === "blocked";
  const options: { value: string; label: string; disabled?: boolean }[] = people.assigneeOptions.filter(option => /^(agent|squad):/.test(option.value));
  const executor = options.find(option => option.value === draft.draftAgentID) || options.find(option => !option.disabled);
  const save = useTeamAction(async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      const assigneeChoice = agent
        ? executor?.value || "none"
        : draft.executor !== "none"
          ? draft.executor
          : draft.owner;
      const [kind, assignee_id] = assigneeChoice.split(":");
      const assignee_type = kind === "member" || kind === "agent" || kind === "squad" ? kind : undefined;
      requestID.current ??= crypto.randomUUID();
      let details = draft.description.trim();
      let taskTitle = agent ? Array.from(details.split("\n")[0]).slice(0, 40).join("").trim() : draft.title.trim();
      let dueDate = agent ? "" : draft.dueDate;
      if (agent) {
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
          prompt: details,
          project_id: draft.projectID || undefined,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        const generated = await waitForTaskDraft(pending.id);
        if (generated.status !== "succeeded" || !generated.draft) {
          throw new Error(generated.error || "智能体起草失败，请重试");
        }
        taskTitle = generated.draft.title.trim() || taskTitle;
        details = generated.draft.description.trim() || details;
        dueDate = generated.draft.due_date || "";
      }
      const ownerId = draft.owner.startsWith("member:") ? draft.owner.slice(7) : user.id;
      const input: CreateIssueRequest = {
        title: taskTitle,
        description: details,
        status: agent ? "todo" : draft.status,
        ...(blocked && { block_reason: draft.blockReason.trim() }),
        priority: agent ? "none" : draft.priority,
        owner_member_id: ownerId,
        ...(assignee_type && assignee_id && { assignee_type, assignee_id }),
        ...(!agent && { start_date: draft.startDate, label_names: draft.labels.split(/[,，]/).map(s => s.trim()).filter(Boolean) }),
        ...(dueDate && { due_date: dueDate }),
        attachment_ids: draft.files.map(file => file.id),
      };
      const result = message
        ? await request(workspace.id, `/room-messages/${message}/task`, IDSchema, { ...input, request_id: requestID.current, project_id: draft.projectID || null, background_summary: background.trim() })
        : await teamApi.createIssue({ ...input, project_id: draft.projectID || undefined, suppress_run: suppressRunForAssignee(assignee_type) });
      onCreated(result.id, keepOpen);
      if (keepOpen) {
        requestID.current = null;
        setCreated(true);
        setDraft({ ...defaults(), mode: draft.mode, draftAgentID: draft.draftAgentID });
        setBackground("");
        titleInput.current?.focus();
      }
    } finally { saving.current = false; }
  });
  const generateBackground = useTeamAction(async () => {
    const result = await request(workspace.id, `/room-messages/${message}/task-background`, z.object({summary:z.string()}), {});
    setBackground(result.summary);
  });
  const busy = save.isPending || uploading || generateBackground.isPending;
  const submitDisabled = busy || uploadFailed || (blocked && !draft.blockReason.trim()) ||
    (agent && (!draft.description.trim() || !executor || !!executor.disabled));
  const submit = () => {
    if (submitDisabled) return;
    if (!agent && !draft.title.trim()) {
      setValidation("请输入任务标题");
      titleInput.current?.focus();
      return;
    }
    if (!agent && draft.dueDate && draft.startDate > draft.dueDate) {
      setValidation("开始日期不能晚于截止日期");
      return;
    }
    setValidation("");
    save.mutate();
  };
  const projectOptions = [{ value: "", label: initialOwner ? "无关联项目" : "无项目" }, ...(projects.data?.projects || []).map(p => ({ value: p.id, label: p.title }))];
  const project = <SearchPicker label="任务项目" value={draft.projectID} options={projectOptions} onChange={projectID => update({ projectID })} disabled={busy}/>;
  return <Modal title={agent ? "通过智能体创建" : "手动创建"} className={initialOwner ? "room-task-modal directory-task-modal" : "room-task-modal"} onClose={() => { if (!saving.current) onClose(); }} initialFocus={() => titleInput.current}>
    <form onSubmit={e => { e.preventDefault(); submit(); }} onKeyDown={e => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.repeat || e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      submit();
    }}>
      <div className="room-task-fields">
        {agent ? <Field label="起草智能体或小队"><SearchPicker label="选择智能体或小队" value={executor?.value || ""} options={options} onChange={draftAgentID => update({ draftAgentID })} disabled={busy}/></Field>
          : <Input ref={titleInput} className="room-task-title" aria-label="任务标题" aria-invalid={!!validation} placeholder="任务标题" value={draft.title} maxLength={200} disabled={busy} onChange={e => { setValidation(""); update({ title: e.target.value }); }}/>}
        <Textarea className="room-task-description" rows={Math.min(10, Math.max(3, draft.description.split("\n").length))} aria-label={agent ? "任务需求" : "任务描述"} placeholder={agent ? "告诉智能体要做什么、期望怎样的结果…" : "添加描述…"} value={draft.description} maxLength={18000} disabled={busy} onChange={e => update({ description: e.target.value })}/>
        {message && <Field label="立项背景摘要">
          <Textarea aria-label="立项背景摘要" placeholder="填写可公开给团队的背景和结论" rows={3} maxLength={2000} value={background} disabled={busy} onChange={e => setBackground(e.target.value)}/>
          <div className="room-task-summary-actions">
            <Action type="button" disabled={busy} onClick={() => generateBackground.mutate()}>
              <Sparkles size={14}/>{generateBackground.isPending ? "Work 正在起草…" : background.trim() ? "重新起草摘要" : "让 Work 起草"}
            </Action>
            <small>摘要可编辑，创建后对任务可见成员公开。原讨论及附件仍需群聊权限。</small>
          </div>
        </Field>}
        {agent ? <>{project}<p className="room-task-hint">只需描述需求，先保存为待规划任务，不会立即执行。</p></> : <>
          <div className="room-task-properties"><Picker label="任务状态" value={draft.status} options={statuses.options} onChange={status => update({ status })} disabled={busy}/>
          <Picker label="任务优先级" value={draft.priority} options={priorities} onChange={priority => update({ priority: priority as TeamDraft["priority"] })} disabled={busy}/>
          <SearchPicker label="任务负责人" searchLabel="搜索负责人（仅成员）" value={draft.owner.startsWith("member:") ? draft.owner : `member:${user.id}`} options={people.memberOptions} onChange={owner => update({ owner })} disabled={busy}/>
          <SearchPicker label="任务执行人" searchLabel="搜索执行人（人或智能体）" value={draft.executor} options={people.executorOptions} onChange={executor => update({ executor })} disabled={busy}/>
          {project}
          <button type="button" className="room-task-more" aria-label="更多任务属性" aria-expanded={more} onClick={() => setMore(value => !value)}><Plus size={13}/>更多</button></div>
          {blocked && <TaskBlockReasonField value={draft.blockReason} onChange={blockReason => update({ blockReason })} disabled={busy}/>}
          {more && <div className="room-task-extra">
            <Field label="开始日期"><TaskDate label="开始日期" max={draft.dueDate || undefined} value={draft.startDate} onChange={startDate => update({ startDate })}/></Field>
            <Field label="截止日期"><TaskDate label="截止日期" min={draft.startDate || undefined} value={draft.dueDate} onChange={dueDate => update({ dueDate })}/></Field>
            <Field label="标签"><Input aria-label="任务标签" placeholder="用逗号分隔" value={draft.labels} disabled={busy} onChange={e => update({ labels: e.target.value })}/></Field>
          </div>}
        </>}
        {direct && <p className="room-task-hint">任务标题和描述对工作区成员可见。</p>}
        {validation && <p className="room-task-error" role="alert">{validation}</p>}
        <Failure error={save.error || generateBackground.error || projects.error || statuses.catalog.error || people.agents.error || people.members.error || people.squads.error}/>
      </div>
      <footer className="room-task-footer">
        {(agent || draft.files.length > 0) && <UploadFiles presentation="task-composer" buttonLabel="添加附件" maxFiles={12} disabled={save.isPending} files={draft.files} onChange={files => update({ files })} onPendingChange={setUploading} onFailureChange={setUploadFailed}/>}
        {created && <p className="room-task-hint" role="status">上一条任务已创建</p>}
        <div><kbd>⌘ Enter</kbd>
          <button type="button" aria-label={agent ? "切换到手动" : "切换到智能体"} disabled={busy} onClick={() => { setValidation(""); update({ mode: agent ? "manual" : "agent" }); }}><ArrowLeftRight size={13}/>{agent ? "切换到手动" : "切换到智能体"}</button>
          <label><input type="checkbox" checked={keepOpen} disabled={busy} onChange={e => setKeepOpen(e.target.checked)}/>继续创建</label>
          <Action primary type="submit" disabled={submitDisabled}>{save.isPending ? "正在创建…" : agent ? "创建任务草稿" : "创建任务"}</Action>
        </div>
      </footer>
    </form>
  </Modal>;
}
