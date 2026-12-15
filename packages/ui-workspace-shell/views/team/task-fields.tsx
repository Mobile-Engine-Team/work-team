import type { Project } from "@multica/core/types";
import type { TeamDraft } from "./draft";
import { teamApi, text, useTeamQuery } from "./client";
import { Field, Input, Textarea, Picker, SearchPicker, Failure } from "./ui";
import { UploadFiles } from "./task-files";
import { TaskBlockReasonField } from "./task-block-reason";
import { Plus } from "lucide-react";

type Option = { value: string; label: string; disabled?: boolean };

export function TaskProjectPicker({ value, onChange, label = text("taskProject"), emptyLabel = text("noProject"), disabled }: {
  value: string;
  onChange: (id: string) => void;
  label?: string;
  emptyLabel?: string;
  disabled?: boolean;
}) {
  const projects = useTeamQuery(["projects"], () => teamApi.listProjects());
  return <>
    <SearchPicker
      label={label}
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[
        { value: "", label: emptyLabel },
        ...(projects.data?.projects || []).map((p) => ({ value: p.id, label: p.title })),
      ]}
    />
    <Failure error={projects.error} retry={() => void projects.refetch()} />
  </>;
}

export function TaskFields({
  draft,
  update,
  owners,
  executors,
  statuses,
  project,
  compact = false,
  onUploading,
  onUploadFailure,
}: {
  draft: TeamDraft;
  update: (patch: Partial<TeamDraft>) => void;
  /** Human-only options for 负责人. */
  owners: Option[];
  /** Member / agent / squad options for 执行人. */
  executors?: Option[];
  statuses: Option[];
  project?: Pick<Project, "id" | "title">;
  compact?: boolean;
  onUploading: (value: boolean) => void;
  onUploadFailure: (value: boolean) => void;
}) {
  const ownerValue = draft.owner.startsWith("member:") ? draft.owner : (owners[0]?.value || "none");
  const owner = compact ? (
    <SearchPicker
      label="任务负责人"
      searchLabel="搜索负责人（仅成员）"
      value={ownerValue}
      options={owners}
      onChange={(owner) => update({ owner })}
    />
  ) : (
    <Picker
      label="负责人"
      value={ownerValue}
      options={owners}
      onChange={(owner) => update({ owner })}
    />
  );
  const executorList = [{ value: "same-owner", label: "同负责人", disabled: !owners.some(option => option.value === ownerValue) }, ...(executors || owners)];
  const selectExecutor = (executor: string) => update({ executor: executor === "same-owner" ? ownerValue : executor });
  const executor = compact ? (
    <SearchPicker
      label="任务执行者"
      searchLabel="搜索执行者"
      value={draft.executor}
      options={executorList}
      onChange={selectExecutor}
    />
  ) : (
    <Picker
      label="执行者"
      value={draft.executor}
      options={executorList}
      onChange={selectExecutor}
    />
  );
  const status = <Picker
    label={compact ? "任务状态" : text("state")}
    value={draft.status}
    options={statuses}
    onChange={(status) => update({ status })}
  />;
  const priority = <Picker
    label={compact ? "任务优先级" : "优先级"}
    value={draft.priority}
    options={[
      { value: "none", label: "无优先级" },
      { value: "low", label: "低" },
      { value: "medium", label: "中" },
      { value: "high", label: "高" },
      { value: "urgent", label: "紧急" },
    ]}
    onChange={(priority) => update({ priority: priority as TeamDraft["priority"] })}
  />;
  const blockReason = draft.status === "blocked" && statuses.some(option => option.value === "blocked") && (
    <TaskBlockReasonField value={draft.blockReason} onChange={blockReason => update({ blockReason })}/>
  );
  const projectPicker = project ? <Input readOnly aria-label={text("taskProject")} value={project.title} /> : (
    <TaskProjectPicker label={compact ? "任务项目" : undefined} value={draft.projectID} onChange={(projectID) => update({ projectID })} />
  );
  const more = <details className="team-task-more-fields">
    <summary aria-label={compact ? "更多任务属性" : undefined}>{compact ? <><Plus size={13} />更多</> : "更多选项"}</summary>
    <div className="team-task-extra-fields">
      <Field label="开始日期">
        <Input type="date" value={draft.startDate} onChange={(e) => update({ startDate: e.target.value })} />
      </Field>
      <Field label={text("project.dueDate")}>
        <Input type="date" value={draft.dueDate} onChange={(e) => update({ dueDate: e.target.value })} />
      </Field>
      <Field label="标签">
        <Input aria-label={compact ? "任务标签" : undefined} placeholder="用逗号分隔" value={draft.labels} onChange={(e) => update({ labels: e.target.value })} />
      </Field>
    </div>
    {draft.dueDate && draft.startDate > draft.dueDate && <p role="alert">截止日期不能早于开始日期</p>}
  </details>;
  const title = <Input autoFocus maxLength={500} aria-label={compact ? "任务标题" : undefined}
    placeholder={compact ? "任务标题" : undefined} value={draft.title} onChange={(e) => update({ title: e.target.value })} />;
  const description = <Textarea rows={4} maxLength={12000} aria-label={compact ? "任务描述" : undefined}
    placeholder={compact ? "添加描述…" : undefined} value={draft.description} onChange={(e) => update({ description: e.target.value })} />;

  return <>
    {compact ? <>
      <div className="team-task-main-fields">{title}{description}</div>
      <div className="team-task-property-strip">{status}{priority}{owner}{executor}{projectPicker}{more}</div>
      {blockReason}
    </> : <>
      <Field label={text("taskTitle")}>{title}</Field>
      <Field label={text("requirements")}>{description}</Field>
      <div className="team-two-fields">
        <Field label="负责人">{owner}</Field>
        <Field label="执行者">{executor}</Field>
      </div>
      <div className="team-two-fields">
        <Field label={text("state")}>{status}</Field>
        <Field label="优先级">{priority}</Field>
      </div>
      {blockReason}
      <div className="team-two-fields">
        <Field label={text("taskProject")}>{projectPicker}</Field>
      </div>
      {more}
    </>}
    <UploadFiles files={draft.files} onChange={(files) => update({ files })}
      onPendingChange={onUploading} onFailureChange={onUploadFailure} />
  </>;
}
