import { TaskBlockReasonDialog, taskBlockReason } from "./task-block-reason";
import { IssueDeliveryActions, IssueDeliveryHistory, IssueReviewSetting, useIssueDelivery } from "./issue-delivery";
import { TaskRunMetrics } from "./task-run-metrics";
import { TaskCancellation } from "./blueprint-cancellation";
import { Progress } from "./progress";
import { useQuery } from "@tanstack/react-query";
import { CollapsibleMessage } from "./collapsible-message";
import { TaskProperties, TaskDetailMenu } from "./task-properties";
import { TaskFields, TaskProjectPicker } from "./task-fields";
import { DraftSchema, generatedDraftPatch, type TeamDraft } from "./draft";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";

type PersonalSource = { title: string; description: string; client: OpenworkServerClient; workspaceId: string; sessionId: string };
import { resolveTaskDraftAgentId, suppressRunForAssignee, waitForTaskDraft } from "./assignee-run";
import { ensureAgentAuth, runFailureHint } from "./model-auth";
import { useEffect, useState, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { useNavigate, useSearchParams, useLocation } from "react-router-dom";
import { Search, Columns3, Bot, Plus, ChevronLeft, ChevronRight, FileText } from "../icons";
import { AlertTriangle, BookOpen, GitBranch, LayoutList, Play, Sparkles, UserRound } from "lucide-react";
import { useWorkPatrolScope } from "./work-patrol";
import { AGENT_ALERT_TYPES, readTaskOwnerId } from "./task-roles";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import { collectDeliverableFiles } from "@multica/core/attachments/deliverables";
import { BUILT_IN_STATUS_ORDER } from "@multica/core/issues/config/status";
import type {
  Agent,
  UpdateIssueRequest,
  Issue,
  Attachment,
  Squad,
  ListIssuesParams,
  Project,
} from "@multica/core/types";
import { teamApi, text, useTeam, useTeamQuery, useTeamAction } from "./client";
import {
  Action,
  Field,
  Input,
  Textarea,
  Picker,
  SearchPicker,
  Failure,
  Empty,
  Modal,
  Status,
  Avatar,
} from "./ui";
import { IssueExecutionStatus } from "./execution-status";
import {
  locate,
  isActiveRun,
  personalRuns,
  sharedTimeline,
} from "./relations";
import { TimelineComposer } from "./timeline";
import {
  splitProjectRequirements,
  joinProjectRequirements,
} from "./project-requirements";
import { TeamMarkdown } from "./markdown";
import {IssueFollowup, IssueRunHistory} from "./issue-followup";
import { SidebarResize, useSidebarWidth } from "../workbench/sidebar-resize";
import { SidePanel } from "./work-tools";
import { IssueSource, useIssueSource } from "./rooms";
import { TaskProjectContext, TaskRequirements, useTaskProjectContext } from "./project-task-context";
import { FileButton, TaskArtifacts, UploadFiles, RunList } from "./task-files";
import { archivedTaskSubscribers, setArchivedTaskPreference, archivedTaskTimeline, readArchivedTask, updateArchivedTask } from "./task-history";
import { memberOptionLabel, memberPrimary } from "./member-display";
export function useTeamPeople() {
  const { workspace, user } = useTeam();
  const agents = useTeamQuery(["agents"], () =>
    teamApi.listAgents({ workspace_id: workspace.id }),
  );
  const issueAgentIdentities = useTeamQuery(["agents", "issue-identities", user.id], () =>
    teamApi.listPrivateIssueAgentIdentities(workspace.id),
  );
  const members = useTeamQuery(["members"], () =>
    teamApi.listMembers(workspace.id),
  );
  const squads = useTeamQuery(["squads"], () => teamApi.listSquads());
  const role = members.data?.find((m) => m.user_id === user.id)?.role || null;
  const allowed = (agent: Agent) =>
    (agent.system_key!=="mobilework" || !agent.owner_id) &&
    canAssignAgentToIssue(agent, { userId: user.id, role }).allowed;
  const allowedSquad = (squad: Squad) => {
    const leader = agents.data?.find((agent) => agent.id === squad.leader_id);
    return !squad.archived_at && !!leader && allowed(leader);
  };
  const workHelperName = (ownerId?: string | null) => {
    const owner =
      memberPrimary(members.data?.find((m) => m.user_id === ownerId)) ||
      memberPrimary(members.data?.find((m) => m.user_id === user.id)) ||
      user.name ||
      "成员";
    return `${owner}的 Work 助手`;
  };
  const agentLabel = (a: Agent) =>
    a.system_key === "mobilework" ? (a.owner_id ? workHelperName(a.owner_id) : "Work") : a.name;
  const name = (id: string | null) => {
    const agent = agents.data?.find((a) => a.id === id);
    if (agent) return agentLabel(agent);
    const privateAgent = issueAgentIdentities.data?.find((a) => a.id === id);
    if (privateAgent) return `${privateAgent.name}（私有智能体）`;
    const member = members.data?.find((m) => m.user_id === id);
    if (member) return memberPrimary(member) || member.email;
    return (
      squads.data?.find((s) => s.id === id)?.name ||
      text(id ? "unknownPerson" : "unassigned")
    );
  };
  const options: {value:string;label:string;disabled?:boolean}[] = [
    { value: "none", label: text("unassigned") },
    ...(members.data || []).map((m) => ({
      value: `member:${m.user_id}`,
      label: `${memberOptionLabel(m)} · ${text("mentionMember")}`,
    })),
    ...(agents.data || []).map((a) => ({
      value: `agent:${a.id}`,
      label: `${agentLabel(a)} · ${text("mentionAgent")}${allowed(a) ? "" : ` · ${text("noPermission")}`}`,
      disabled: !allowed(a),
    })),
  ];
  options.push(
    ...(squads.data || [])
      .filter((s) => !s.archived_at)
      .map((s) => ({
        value: `squad:${s.id}`,
        label: `${s.name} · ${text("mentionSquad")}${allowedSquad(s) ? "" : ` · ${text("noPermission")}`}`,
        disabled: !allowedSquad(s),
      })),
  );
  const memberOptions = [
    ...(members.data || []).map((m) => ({ value: `member:${m.user_id}`, label: memberOptionLabel(m) })),
  ];
  const executorOptions: typeof options = [
    { value: "none", label: "无执行人" },
    ...memberOptions,
    ...(agents.data || []).map((a) => ({ value: `agent:${a.id}`, label: agentLabel(a), disabled: !allowed(a) })),
    ...(squads.data || []).filter((s) => !s.archived_at).map((s) => ({
      value: `squad:${s.id}`, label: s.name, disabled: !allowedSquad(s),
    })),
  ];
  /** @deprecated Prefer memberOptions (负责人) + executorOptions (执行人). */
  const assigneeOptions = [
    { value: "none", label: "无负责人" },
    ...executorOptions.filter((o) => o.value !== "none"),
  ];
  return {
    assigneeOptions,
    memberOptions,
    executorOptions,
    agents,
    issueAgentIdentities,
    members,
    squads,
    role,
    allowed,
    allowedSquad,
    name,
    options,
  };
}
export function useStatuses() {
  const catalog = useTeamQuery(["statuses"], () => teamApi.listIssueStatuses());
  const options =
    catalog.data?.statuses
      .filter((s) => !s.archived_at)
      .map((s) => ({
        value: s.key,
        label: s.is_system ? text(`status.${s.key}`) : s.name,
      })) ||
    BUILT_IN_STATUS_ORDER.map((s) => ({
      value: s,
      label: text(`status.${s}`),
    }));
  return { catalog, options };
}
export function NewTask({
  inline=false,
  onClose,
  onCreated,
  source,
  initialOwner,
  initialFields,
  parentIssue,
  draft: suppliedDraft,
  onDraftChange,
  onDiscard,
  onChangeWorkspace,
  followup,
}: {
  inline?: boolean;
  onClose: () => void;
  onCreated: (id: string, title: string) => void | Promise<void>;
  parentIssue?: string;
  followup?: {
    project: Pick<Project, "id" | "title">;
    topicID: string;
    topicTitle: string;
    revision: number;
    conclusion: string;
  };
  source?: PersonalSource;
  draft?: TeamDraft;
  initialOwner?: string;
  initialFields?: Partial<Pick<TeamDraft,"status"|"priority"|"owner"|"projectID">>;
  onDraftChange?: (patch: Partial<TeamDraft>) => void;
  onDiscard?: () => void;
  onChangeWorkspace?: () => void;
}) {
  const { workspace, user } = useTeam();
  const people = useTeamPeople();
  const { options } = useStatuses();
  const defaultOwner = `member:${user.id}`;
  const [localDraft, setLocalDraft] = useState(() =>
    DraftSchema.parse({
      projectID: followup?.project.id,
      owner: initialOwner?.startsWith("member:") ? initialOwner : defaultOwner,
      executor: initialOwner || "none",
      ...initialFields,
    }),
  );
  const [continueCreating, setContinueCreating] = useState(false);
  const [requestID] = useState(() => crypto.randomUUID());
  const draft = suppliedDraft || localDraft;
  const update = (patch: Partial<TeamDraft>) =>
    onDraftChange
      ? onDraftChange(patch)
      : setLocalDraft((d) => ({ ...d, ...patch }));
  const { title, description, owner, executor, status, mode, excerpts, files } = draft;
  const [uploading, setUploading] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const assigneeChoice = executor !== "none" ? executor : owner.startsWith("member:") ? owner : "none";
  const [type, agentId] = assigneeChoice.split(":");
  const artifacts = useQuery({
    queryKey: ["personalArtifacts", source?.workspaceId, source?.sessionId],
    queryFn: () =>
      source
        ? source.client.listArtifacts(source.workspaceId, source.sessionId)
        : Promise.resolve({ items: [] }),
    enabled: !!source,
  });
  const selectedArtifacts = (artifacts.data?.items || []).filter(
    (f) => !draft.excludedArtifacts.includes(f.id),
  );
  const generated = useQuery({
    queryKey: ["team", workspace.id, "taskDraft", draft.draftRequestID],
    enabled: !!draft.draftRequestID,
    queryFn: () => teamApi.getTaskDraft(draft.draftRequestID!),
    refetchInterval: (q) =>
      q.state.data &&
      ["succeeded", "failed", "cancelled"].includes(q.state.data.status)
        ? false
        : 2000,
  });
  const drafting =
    !!draft.draftRequestID &&
    !generated.error &&
    !["succeeded", "failed", "cancelled"].includes(
      generated.data?.status || "",
    );
  useEffect(() => {
    const patch = generatedDraftPatch(draft, generated.data);
    if (patch) update(patch);
  }, [draft, generated.data, update]);
  const generate = useTeamAction(async () => {
    const choice = draft.draftAgentID || "work";
    const leader = choice.startsWith("squad:")
      ? people.squads.data?.find((s) => s.id === choice.slice(6))?.leader_id
      : choice.startsWith("agent:")
        ? choice.slice(6)
        : choice;
    if (leader && leader !== "work" && !people.agents.data?.some((a) => a.id === leader && a.system_key === "mobilework")) {
      await ensureAgentAuth(leader, user.id, workspace.id);
    }
    const context = [
      draft.draftPrompt,
      source ? `${source.title}\n${source.description}` : "",
      ...excerpts,
    ]
      .filter(Boolean)
      .join("\n\n");
    const response = await teamApi.generateTaskDraft({
      request_id: crypto.randomUUID(),
      agent_id: resolveTaskDraftAgentId(choice, people.agents.data),
      prompt: context,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      project_id: followup?.project.id || draft.projectID || undefined,
      topic_id: followup?.topicID,
      revision: followup?.revision,
    });
    const generated = await waitForTaskDraft(response.id);
    if (generated.status !== "succeeded" || !generated.draft) {
      throw new Error(generated.error || text("draftGenerationFailed"));
    }
    const draftedTitle = generated.draft.title.trim() || Array.from(context.split("\n").find((line) => line.trim())?.trim() || "新任务").slice(0, 40).join("");
    const draftedDescription = [
      generated.draft.description.trim() || draft.draftPrompt.trim(),
      source
        ? `### ${text("sourceTask")}\n\n${source.title}\n\n${source.description}`
        : "",
      ...excerpts
        .filter((s) => s.trim())
        .map((s) => `### ${text("sharedExcerpt")}\n\n${s}`),
    ]
      .filter(Boolean)
      .join("\n\n");
    const workAgentId = people.agents.data?.find((a) => a.system_key === "mobilework" && !a.owner_id)?.id;
    const [assignee_type, assignee_id] = choice.startsWith("squad:")
      ? (["squad", choice.slice(6)] as const)
      : choice.startsWith("agent:")
        ? (["agent", choice.slice(6)] as const)
        : choice === "work" || people.agents.data?.some((a) => a.id === choice && a.system_key === "mobilework")
          ? (["agent", workAgentId || choice] as const)
          : (["agent", choice] as const);
    if (followup) {
      await teamApi.createTopicFollowup(followup.project.id, followup.topicID, {
        request_id: requestID,
        revision: followup.revision,
        kind: "create",
        title: draftedTitle,
        description: draftedDescription,
        status: "todo",
        due_date: generated.draft.due_date || "",
        assignee_type,
        assignee_id: assignee_id || "",
        attachment_ids: files.map((f) => f.id),
      });
      await onCreated("", draftedTitle);
      return;
    }
    const issue = await teamApi.createIssue({
      suppress_run: suppressRunForAssignee(assignee_type),
      parent_issue_id: parentIssue,
      title: draftedTitle,
      description: draftedDescription,
      status: "todo",
      attachment_ids: files.map((f) => f.id),
      priority: "none",
      ...(generated.draft.due_date && { due_date: generated.draft.due_date }),
      project_id: draft.projectID || undefined,
      owner_member_id: user.id,
      ...((assignee_type === "agent" || assignee_type === "squad") && assignee_id
        ? { assignee_type, assignee_id }
        : {}),
    });
    if (continueCreating && !source && !followup) {
      setLocalDraft(DraftSchema.parse({
        projectID: draft.projectID,
        owner: defaultOwner,
        executor: choice.startsWith("agent:") || choice.startsWith("squad:") ? choice : "none",
        ...initialFields,
        mode: "agent",
        draftAgentID: choice,
      }));
      return;
    }
    update({ created: { id: issue.id, title: issue.title } });
    await onCreated(issue.id, issue.title);
  });
  const quick = useQuery({
    queryKey: ["team", workspace.id, "quickResult", draft.pendingTaskId],
    enabled: !!draft.pendingTaskId && !!draft.pendingAgentId,
    queryFn: async () => {
      let before: string | undefined;
      do {
        const page = await teamApi.listAgentTasksPage(draft.pendingAgentId!, {
          before,
        });
        const task = page.tasks.find((t) => t.id === draft.pendingTaskId);
        if (task) return task;
        before = page.nextCursor || undefined;
      } while (before);
      throw new Error(text("quickResultMissing"));
    },
    refetchInterval: (q) =>
      q.state.data &&
      ["completed", "failed", "cancelled"].includes(q.state.data.status)
        ? false
        : 2000,
  });
  const link = useTeamAction(async (issue: { id: string; title: string }) => {
    update({ created: issue });
    await onCreated(issue.id, issue.title);
  });
  const quickIssue = useTeamQuery(
    ["quickIssue", quick.data?.issue_id],
    () => teamApi.getIssue(quick.data!.issue_id),
    !!quick.data?.issue_id,
  );
  const linked = useRef("");
  useEffect(() => {
    if (
      !quickIssue.data ||
      linked.current === quickIssue.data.id ||
      draft.created
    )
      return;
    linked.current = quickIssue.data.id;
    link.mutate({ id: quickIssue.data.id, title: quickIssue.data.title });
  }, [quickIssue.data, draft.created]);
  const action = useTeamAction(async () => {
    if (draft.created) return onCreated(draft.created.id, draft.created.title);
    const uploaded = { ...draft.uploadedArtifacts };
    const selectedFiles = [...files];
    if (source)
      for (const file of selectedArtifacts) {
        const version = JSON.stringify([file.id, file.updatedAt, file.size]);
        if (!uploaded[version]) {
          const data = await source.client.downloadArtifact(
            source.workspaceId,
            file.id,
            source.sessionId,
          );
          uploaded[version] = await teamApi.uploadFile(
            new File(
              [data.data],
              file.name ||
                file.path?.split(/[\\/]/).pop() ||
                data.filename ||
                file.id,
              {
                type:
                  file.mime || data.contentType || "application/octet-stream",
              },
            ),
          );
          update({ uploadedArtifacts: { ...uploaded } });
        }
        selectedFiles.push(uploaded[version]);
      }
    const context = [
      description.trim(),
      source
        ? `### ${text("sourceTask")}\n\n${source.title}\n\n${source.description}`
        : "",
      ...excerpts
        .filter((s) => s.trim())
        .map((s) => `### ${text("sharedExcerpt")}\n\n${s}`),
    ]
      .filter(Boolean)
      .join("\n\n");
    const attachment_ids = [...new Set(selectedFiles.map((f) => f.id))];
    if (followup) {
      await teamApi.createTopicFollowup(followup.project.id, followup.topicID, {
        request_id: requestID,
        revision: followup.revision,
        kind: "create",
        title: title.trim(),
        description: context,
        status,
        ...(status === "blocked" && { block_reason: draft.blockReason.trim() }),
        due_date: draft.dueDate,
        assignee_type: type === "none" ? "" : type,
        assignee_id: agentId || "",
        attachment_ids,
      });
      await onCreated("", title.trim());
      return;
    }
    const ownerId = owner.startsWith("member:") ? owner.slice(7) : user.id;
    const issue = await teamApi.createIssue({
      suppress_run: suppressRunForAssignee(type === "none" ? "" : type),
      parent_issue_id: parentIssue,
      title: title.trim(),
      description: context,
      status,
      ...(status === "blocked" && { block_reason: draft.blockReason.trim() }),
      attachment_ids,
      priority: draft.priority,
      start_date: draft.startDate || undefined,
      ...{label_names: draft.labels.split(/[,，]/).map(s=>s.trim()).filter(Boolean)},
      due_date: draft.dueDate || undefined,
      project_id: draft.projectID || undefined,
      owner_member_id: ownerId,
      ...(type === "agent" || type === "member" || type === "squad"
        ? { assignee_type: type, assignee_id: agentId }
        : {}),
    });
    if (continueCreating && !source && !followup) {
      setLocalDraft(DraftSchema.parse({
        projectID: draft.projectID,
        owner: initialOwner?.startsWith("member:") ? initialOwner : defaultOwner,
        executor: initialOwner || "none",
        ...initialFields,
      }));
      return;
    }
    update({ created: { id: issue.id, title: issue.title } });
    await onCreated(issue.id, issue.title);
  });
  const busy =
    action.isPending || link.isPending || generate.isPending || uploading;
  const canCreate = !busy && !uploadFailed && !(draft.dueDate && draft.startDate > draft.dueDate) &&
    !!title.trim() && (status !== "blocked" || !!draft.blockReason.trim()) &&
    owner.startsWith("member:") &&
    (!source || (!artifacts.isPending && !artifacts.error));
  const canGenerate = !busy && !!draft.draftPrompt.trim() && (!source || (!artifacts.isPending && !artifacts.error));
  const submitOnShortcut = (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.repeat || e.nativeEvent.isComposing || e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
    if (draft.created || draft.pendingTaskId || e.target instanceof HTMLButtonElement) return;
    if (mode === "agent" ? !canGenerate : !canCreate) return;
    e.preventDefault();
    e.stopPropagation();
    if (mode === "agent") generate.mutate();
    else action.mutate();
  };
  const close = () => {
    if (!busy) onClose();
  };
  const body = <>
      {draft.created ? (
        <>
          <p>{text("createdLinkPending")}</p>
          <Failure error={action.error || link.error} />
          <Action disabled={busy} onClick={() => action.mutate()}>
            {text("retryLink")}
          </Action>
        </>
      ) : draft.pendingTaskId ? (
        <>
          <p role="status">
            {text(
              quick.data?.status === "failed" ||
                quick.data?.status === "cancelled"
                ? "quickFailed"
                : quick.data?.status === "completed" && !quick.data.issue_id
                  ? "quickUnconfirmed"
                  : "quickSubmitted",
            )}
          </p>
          <Failure
            error={quick.error || quickIssue.error}
            retry={() => {
              void quick.refetch();
              if (quick.data?.issue_id) void quickIssue.refetch();
            }}
          />
          {quick.data?.error && (
            <p>
              {text(
                runFailureHint(quick.data.error, quick.data.failure_reason),
              )}
            </p>
          )}
          <Action onClick={() => void quick.refetch()}>
            {text("refresh")}
          </Action>
          {quick.data &&
            ["failed", "cancelled", "completed"].includes(quick.data.status) &&
            !quick.data.issue_id && (
              <Action
                onClick={() =>
                  update({
                    pendingTaskId: undefined,
                    pendingAgentId: undefined,
                  })
                }
              >
                {text("back")}
              </Action>
            )}
          <Action onClick={close}>{text("close")}</Action>
        </>
      ) : (
        <>
          <div className="team-toolbar">
            <small>
              {workspace.name}
              {source ? ` · ${text("draftSaved")}` : ""}
            </small>
            {onChangeWorkspace && (
              <Action size="sm" disabled={busy} onClick={onChangeWorkspace}>
                {text("changeWorkspace")}
              </Action>
            )}
          </div>
          <fieldset disabled={busy} className="team-create-fields">
            <div className="team-filter team-create-tabs">
              {["manual", "agent"].map((m) => (
                <button
                  key={m}
                  disabled={drafting || generate.isPending}
                  className={mode === m ? "active" : ""}
                  onClick={() =>
                    update({
                      mode: m === "agent" ? "agent" : "manual",
                      draftPrompt: draft.draftPrompt || description,
                    })
                  }
                >
                  {text(`create.${m}`)}
                </button>
              ))}
            </div>
            {followup && (
              <section className="team-context-preview">
                <strong>
                  {followup.project.title} · {followup.topicTitle} ·{" "}
                  {text("project.sourceVersions")} V{followup.revision}
                </strong>
                <CollapsibleMessage content={followup.conclusion} />
              </section>
            )}
            {mode === "agent" && (
              <section className="team-draft-generation">
                  <Field label={text("draftAssistant")}>
                    <Picker
                      label={text("draftAssistant")}
                      disabled={generate.isPending}
                      value={draft.draftAgentID || "work"}
                      options={[
                        { value: "work", label: "Work" },
                        ...(people.agents.data || []).filter(a=>a.system_key!=="mobilework").map((a) => ({
                          value: a.id,
                          label: people.name(a.id),
                          disabled: !people.allowed(a),
                        })),
                        ...(people.squads.data||[]).filter(s=>!s.archived_at).map(s=>({value:"squad:"+s.id,label:s.name+" · 小队",disabled:!people.allowedSquad(s)})),
                      ]}
                      onChange={(draftAgentID) => update({ draftAgentID, draftRequestID: undefined, generated: false, draftConfirmed: false })}
                    />
                  </Field>
                <Field label={text("draftPrompt")}>
                  <Textarea
                    autoFocus
                    rows={5}
                    maxLength={12000}
                    value={draft.draftPrompt}
                    placeholder={text("draftPromptPlaceholder")}
                    disabled={generate.isPending}
                    onChange={(e) =>
                      update({
                        draftPrompt: e.target.value,
                        draftRequestID: undefined,
                        generated: false,
                        draftConfirmed: false,
                      })
                    }
                  />
                </Field>
                {inline && <TaskProjectPicker
                  label="任务项目"
                  emptyLabel="关联项目（可选）"
                  value={draft.projectID}
                  onChange={(projectID) => {
                    if (!generate.isPending) update({ projectID });
                  }}
                  disabled={generate.isPending}
                />}
                <div className="team-draft-controls">
                  <Action
                    primary
                    disabled={!canGenerate}
                    onClick={() => generate.mutate()}
                  >
                    {generate.isPending ? text("working") : text("createTask")}
                  </Action>
                </div>
                <p className="team-draft-hint">写好需求后直接创建，智能体会起草并创建任务。</p>
                {generate.isPending && (
                  <Progress active>
                    智能体正在起草并创建…
                  </Progress>
                )}
                <Failure
                  error={generate.error}
                  retry={() => generate.mutate()}
                />
              </section>
            )}
            {mode === "manual" && (
              <section className="team-draft-fields">
                <TaskFields
                  draft={draft}
                  update={update}
                  compact={inline}
                  owners={people.memberOptions}
                  executors={people.executorOptions}
                  statuses={options}
                  project={followup?.project}
                  onUploading={setUploading}
                  onUploadFailure={setUploadFailed}
                />
              </section>
            )}
            {source && (
              <section className="team-context-preview">
                <strong>{text("contextPreview")}</strong>
                <p>{text("shareBoundary")}</p>
                <details>
                  <summary>
                    {text("sourceTask")} · {source.title}
                  </summary>
                  <p className="team-preserve-text">
                    {source.description || text("noSourceDescription")}
                  </p>
                </details>
                <strong>
                  {text("sourceArtifacts")} · {selectedArtifacts.length}/
                  {artifacts.data?.items.length || 0}
                </strong>
                {artifacts.isPending && <p>{text("loading")}</p>}
                <Failure
                  error={artifacts.error}
                  retry={() => void artifacts.refetch()}
                />
                {artifacts.data?.items.map((f) => (
                  <label className="team-material-row" key={f.id}>
                    <input
                      type="checkbox"
                      checked={!draft.excludedArtifacts.includes(f.id)}
                      onChange={(e) =>
                        update({
                          excludedArtifacts: e.target.checked
                            ? draft.excludedArtifacts.filter(
                                (id) => id !== f.id,
                              )
                            : [...draft.excludedArtifacts, f.id],
                        })
                      }
                    />
                    <span>
                      {f.name || f.path?.split(/[\\/]/).pop() || f.id}
                    </span>
                    <small>
                      {f.size == null ? "" : `${(f.size / 1024).toFixed(1)} KB`}
                    </small>
                  </label>
                ))}
                {artifacts.data?.items.length === 0 && (
                  <p>{text("noSourceArtifacts")}</p>
                )}
                {excerpts.map((value, index) => (
                  <div className="team-excerpt-editor" key={index}>
                    <Field label={`${text("sharedExcerpt")} ${index + 1}`}>
                      <Textarea
                        value={value}
                        onChange={(e) =>
                          update({
                            excerpts: excerpts.map((v, n) =>
                              n === index ? e.target.value : v,
                            ),
                          })
                        }
                      />
                    </Field>
                    <Action
                      size="sm"
                      onClick={() =>
                        update({
                          excerpts: excerpts.filter((_, n) => n !== index),
                        })
                      }
                    >
                      {text("removeExcerpt")}
                    </Action>
                  </div>
                ))}
              </section>
            )}
          </fieldset>
          <Failure
            error={action.error || people.agents.error || people.squads.error}
          />
          <div className="team-create-footer">
            <p className="team-trigger-hint">{text("createNoStart")}</p>
            <div className="team-actions">
              {!source && !followup && <label><input type="checkbox" checked={continueCreating} onChange={e=>setContinueCreating(e.target.checked)}/>继续创建</label>}
              {onDiscard && (
                <Action disabled={busy} onClick={onDiscard}>
                  {text("discardDraft")}
                </Action>
              )}
              {inline && <kbd className="wb-task-keyhint" aria-hidden="true">{navigator.platform.includes("Mac") ? "⌘" : "Ctrl"} Enter</kbd>}
              <span className="team-spacer" />
              {mode === "manual" && <Action
                primary
                disabled={!canCreate}
                onClick={() => action.mutate()}
              >
                {text(busy ? "working" : "createTask")}
              </Action>}
            </div>
          </div>
        </>
      )}
    </>;
  if(inline) return <section className="wb-home-task" aria-label="新建任务" onKeyDown={submitOnShortcut}>
    <header><div className="wb-home-tabs"><button type="button" onClick={close}>会话</button><button type="button" aria-pressed="true">任务</button></div>
    <span>创建者　{user.name}</span><Action disabled={busy||drafting} onClick={()=>update({mode:mode==="agent"?"manual":"agent",draftPrompt:draft.draftPrompt||description})} aria-label={mode==="agent"?"切换到手动":"切换到智能体"}>{mode==="agent"?"智能体":"手动"}</Action></header>
    {body}</section>;
  return <Modal title={text(followup ? "project.followup.create" : "newTask")} onClose={close} wide className="team-create-modal">{body}</Modal>;
}
export function TaskDetail({ id }: { id: string }) {
  const location = useLocation();
  const [detailParams] = useSearchParams();
  const archived = detailParams.get("history") === "1";
  const sourceRoute =
    typeof location.state?.personalSourceRoute === "string" &&
    /^\/(session(?:\/|$)|workspace\/[^/]+\/session(?:\/|$))/.test(
      location.state.personalSourceRoute,
    )
      ? location.state.personalSourceRoute
      : null;
  const { workspace, user } = useTeam();
  const navigate = useNavigate();
  const people = useTeamPeople();
  const { options } = useStatuses();
  const subscribers = useTeamQuery<{ user_type: string; user_id: string }[]>([archived ? "archived-subscribers" : "subscribers", id], () =>
    archived ? archivedTaskSubscribers(workspace.id, id) : teamApi.listIssueSubscribers(id),
  );
  const taskFile = useRef<HTMLInputElement>(null);
  const deliveryFile = useRef<HTMLInputElement>(null);
  const source = useIssueSource(id,!archived);
  const [chatIssueId, setChatIssueId] = useState("");
  const chatOpen = chatIssueId === id;
  const chatWidth = useSidebarWidth("right", "task-chat");
  useEffect(() => { setChatIssueId(""); }, [id]);
  const [followupPanel, setFollowupPanel] = useState("");
  const [showSubscribers, setShowSubscribers] = useState(false);
  const patrol = useWorkPatrolScope("issue", id, !archived);
  const changeSubscriber = useTeamAction(async ({id: memberId, add}: {id: string; add: boolean}) => {
    if (archived) await setArchivedTaskPreference(workspace.id, id, "subscription", add, memberId);
    else if (add) await teamApi.subscribeToIssue(id, memberId, "member");
    else await teamApi.unsubscribeFromIssue(id, memberId, "member");
    await subscribers.refetch();
  });
  const subscribed = subscribers.data?.some(
    (s) => s.user_type === "member" && s.user_id === user.id,
  );
  const subscribe = useTeamAction(async () =>
    archived
      ? setArchivedTaskPreference(workspace.id, id, "subscription", !subscribed)
      : subscribed ? teamApi.unsubscribeFromIssue(id) : teamApi.subscribeToIssue(id),
  );
  const issue = useTeamQuery([archived ? "archived-issue" : "issue", id], () =>
    archived ? readArchivedTask(workspace.id, id) : teamApi.getIssue(id),
  );
  const lineage = useTaskProjectContext(issue.data, !archived);
  const stopRun = useTeamAction((runId: string) => teamApi.cancelTask(id, runId));
  const sourceProject = useTeamQuery(
    ["project", issue.data?.project_id],
    () => teamApi.getProject(issue.data!.project_id!),
    !!issue.data?.project_id,
  );
  const timeline = useQuery({
    queryKey:["team",workspace.id,archived ? "archived-timeline" : "timeline",id],
    queryFn:()=>archived ? archivedTaskTimeline(workspace.id, id) : teamApi.listTimeline(id),
    refetchInterval:(state)=>archived && state.state.data?.some(entry=>{
      const pending=entry.details?.archive_agent_runs;
      return Array.isArray(pending) && pending.some(run=>run.status==="queued" || run.status==="running");
    }) ? 1600 : false,
  });
  const attachments = useTeamQuery(["attachments", id], () =>
    teamApi.listAttachments(id), !archived,
  );
  const uploadTaskFiles = useTeamAction(async (files: File[]) => {
    try {
      for (const file of files) await teamApi.uploadFile(file, {issueId: id, workspaceId: workspace.id});
    } finally {
      await attachments.refetch();
    }
  });
  const {data: delivery, error: deliveryError} = useIssueDelivery(id, !archived);
  const receipts = archived ? [] : delivery?.manualReceipts ?? [];
  const runs = useTeamQuery(["runs", id], () => teamApi.listTasksByIssue(id), !archived);
  const notices = useTeamQuery(["inbox", false], () => teamApi.listInbox(), !archived);
  const notice = notices.data?.find(
    (item) => item.issue_id === id && !item.read && item.details?.comment_id,
  );
  const readNotice = useTeamAction(async (noticeId: string) =>
    teamApi.markInboxRead(noticeId),
  );
  const highlightCommentId = detailParams.get("comment");
  const locatedComment = useRef<string | null>(null);
  useEffect(() => {
    if (!highlightCommentId) {
      locatedComment.current = null;
      return;
    }
    if (highlightCommentId !== locatedComment.current && issue.data && timeline.data &&
        locate(`comment-${highlightCommentId}`)) {
      locatedComment.current = highlightCommentId;
    }
  }, [highlightCommentId, issue.data?.id, timeline.data]);
  const [edit, setEdit] = useState(false);
  const [blockIssueId, setBlockIssueId] = useState<string>();
  const [editingTitle,setEditingTitle] = useState(false);
  const [editingRevision,setEditingRevision] = useState<number>();
  const discardTitle=useRef(false);
  const [editingBody,setEditingBody] = useState(false);
  const discardBody=useRef(false), bodyBase=useRef("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [projectRequirements, setProjectRequirements] = useState<string | null>(
    null,
  );
  const update = useTeamAction(
    async ({patch}: {patch: UpdateIssueRequest}) => {
      const next = {
        expected_revision: issue.data?.revision,
        ...patch,
        suppress_run: "assignee_type" in patch ? suppressRunForAssignee(patch.assignee_type) : true,
      };
      if (archived) await updateArchivedTask(workspace.id, id, next);
      else await teamApi.updateIssue(id, next);
      setEdit(false);setEditingTitle(false);setEditingBody(false);
    },
  );
  useEffect(() => {
    const topic = issue.data?.metadata.project_topic_id,
      project = issue.data?.metadata.topic_project_id;
    if (!archived && typeof topic === "string" && typeof project === "string")
      navigate(
        `/team/${workspace.slug}?view=projects&project=${project}&section=overview`,
        { replace: true },
      );
  }, [archived, issue.data?.metadata, navigate, workspace.slug]);
  useEffect(() => {
    const data = issue.data;
    if (location.state?.editTask !== id || data?.id !== id) return;
    const parts = splitProjectRequirements(data.description || "");
    setTitle(data.title); setDescription(parts.description); setProjectRequirements(parts.requirements);
    setEditingRevision(data.revision); setEdit(true);
    navigate(location.pathname + location.search, {replace:true,state:{...location.state,editTask:undefined}});
  }, [id, issue.data, location, navigate]);
  if (!issue.data)
    return (
      <>
        <Failure error={issue.error} retry={() => void issue.refetch()} />
        <Empty>{text("loading")}</Empty>
      </>
    );
  const item = issue.data;
  const visibleRuns = personalRuns(runs.data || [], user.id);
  const visibleEntries = sharedTimeline(timeline.data || [], visibleRuns);
  const deliverablesCount = collectDeliverableFiles(visibleEntries).reduce((sum, file) => sum + file.versions.length, 0);
  const automated = item.assignee_type === "agent" || item.assignee_type === "squad";
  const activeRun = visibleRuns.find(run => isActiveRun(run) && !run.trigger_comment_id);
  const executing = !archived && automated && item.status === "in_progress";
  const prereq = delivery?.prerequisiteReviewId ? "前置已变更待复核"
    : delivery?.prerequisiteReason || lineage.prerequisites === "waiting" ? "前置条件：待就绪"
    : lineage.prerequisites === "ready" && delivery ? "前置条件：已就绪" : null;
  const base = "/team/" + workspace.slug;
  const listUrl = base+"?"+(location.state?.taskListSearch || "view=tasks");
  const projectUrl = base+"?view=projects&project="+item.project_id;
  const openBlueprint = () => navigate(projectUrl+"&section=blueprint&focusIssue="+item.id);
  const openReferencedTask = (task:Issue) => navigate(`${base}/issue/${task.id}${task.project_id ? `?project=${task.project_id}&section=tasks` : ""}`,
    {state:{taskIds: lineage.live.data?.map(i=>i.id)}});
  const fromProject = !!item.project_id && detailParams.has("project");
  const originQuery = new URLSearchParams(location.state?.directorySearch ?? "");
  const originAgent = detailParams.get("fromAgent"), originSquad = detailParams.get("fromSquad");
  if (originAgent) {
    originQuery.set("view", "agents");
    originQuery.set("agent", originAgent);
    const scope = detailParams.get("directoryScope");
    if (scope) originQuery.set("scope", scope);
  } else if (originSquad) {
    originQuery.set("view", "squads");
    originQuery.set("squad", originSquad);
  }
  const fromSquad = originQuery.get("view") === "squads" && !!originQuery.get("squad");
  const fromAgent = originQuery.get("view") === "agents" && !!originQuery.get("agent");
  const backUrl = fromSquad || fromAgent ? base + "?" + originQuery.toString() : fromProject ? projectUrl + "&section=" + (detailParams.get("section") || "tasks") : listUrl;
  const beginDescription = () => {
    setEditingRevision(item.revision);
    bodyBase.current=item.description || "";
    const parts = splitProjectRequirements(bodyBase.current);
    setDescription(parts.description);setProjectRequirements(parts.requirements);
  };
  const editIssue = () => { setTitle(item.title);beginDescription();setEdit(true); };
  const saveBody = () => {
    if (discardBody.current || update.isPending) return;
    const next=joinProjectRequirements(description,projectRequirements);
    if (next===bodyBase.current) {setEditingBody(false);return;}
    update.mutate({patch:{expected_revision:editingRevision,description:next,description_base:bodyBase.current}});
  };
  const taskIds = (location.state?.taskIds || []) as string[];
  const openAdjacent = (adjacent: string) => {
    const query = new URLSearchParams(location.search);
    query.delete("comment");
    if ((location.state?.archivedTaskIds as string[] | undefined)?.includes(adjacent)) query.set("history", "1");
    else query.delete("history");
    const search = query.toString();
    navigate(base + "/issue/" + adjacent + (search ? "?" + search : ""), {state: location.state});
  };
  const runAgent = item.assignee_type === "agent" ? item.assignee_id : item.assignee_type === "squad"
    ? people.squads.data?.find(s => s.id === item.assignee_id && !s.archived_at)?.leader_id : null;
  const canRun = !archived && !!runAgent && !!people.agents.data?.some(a => a.id === runAgent && !a.archived_at && people.allowed(a));
  const ownerMemberId = readTaskOwnerId(item, user.id);
  const ownerValue = ownerMemberId ? `member:${ownerMemberId}` : "";
  const executorValue = item.assignee_id ? `${item.assignee_type}:${item.assignee_id}` : "none";
  const executorLocked = update.isPending || archived || item.status === "in_review";
  const changeExecutor = (value: string) => {
    const [type, executorId] = value.split(":");
    update.mutate({
      patch: {
        assignee_type: type === "agent" || type === "member" || type === "squad" ? type : null,
        assignee_id: executorId || null,
      },
    });
  };
  const agentAlerts = (notices.data || []).filter(
    (n) => n.issue_id === id && !n.read && AGENT_ALERT_TYPES.has(String(n.type)),
  );
  return (
    <section className="v3-issue-detail" aria-label="任务详情">
      <nav className="v3-issue-toolbar">
        <button aria-label={fromSquad?"返回小队":fromAgent?"返回智能体":fromProject?"返回项目":"返回看板"} onClick={()=>navigate(backUrl)}><ChevronLeft size={17}/></button>
        <span className="v3-issue-breadcrumb">{sourceProject.data?.title || "任务"}<ChevronRight size={12}/><strong>{item.identifier} {item.title}</strong></span>
        {sourceRoute && <button onClick={()=>navigate(sourceRoute)}>{text("backToPersonal")}</button>}
        {fromProject && <button onClick={()=>navigate(listUrl)}>{text("backToTasks")}</button>}
        {!!item.project_id && <button className="v4-task-blueprint" title="在蓝图中定位" onClick={openBlueprint}>
          <GitBranch size={14}/><span>在蓝图中定位</span>
        </button>}
        {patrol.control}
        <button type="button" className="v4-task-companion" title="伴随助手" aria-expanded={chatOpen} onClick={() => setChatIssueId(chatOpen ? "" : id)}>
          <Sparkles size={15}/><span>{chatOpen ? "收起伴随助手" : "伴随助手"}</span>
        </button>
        {[-1,1].map(offset=>{
          const index=taskIds.indexOf(id),adjacent=index>=0?taskIds[index+offset]:null;
          return <button key={offset} aria-label={offset<0?"上一个任务":"下一个任务"} disabled={!adjacent} onClick={()=>{if (adjacent) openAdjacent(adjacent);}}>
            {offset<0?<ChevronLeft size={15}/>:<ChevronRight size={15}/>}</button>
        })}
        <button className="v3-mobile-side-chat" aria-label="打开伴随助手" onClick={() => setChatIssueId(id)}><Bot size={17}/></button>
        <TaskDetailMenu issue={item} onEdit={editIssue} onWake={()=>setFollowupPanel("schedule")}
          onCopy={copy=>navigate(`/team/${workspace.slug}/issue/${copy}`)}
        onDelete={()=>navigate(backUrl)}/>
      </nav>
      <Failure error={patrol.error}/>
      {agentAlerts.length > 0 && (
        <div className="v3-task-agent-alert" role="alert">
          <AlertTriangle size={16}/>
          <div>
            <strong>智能体执行异常</strong>
            <p>{agentAlerts[0].title || agentAlerts[0].body || "执行失败，请负责人决策后重试或改派。"}</p>
          </div>
          <button type="button" onClick={() => readNotice.mutate(agentAlerts[0].id)}>已知晓</button>
          {canRun && <button type="button" className="is-primary" onClick={() => setFollowupPanel("run")}>重新执行</button>}
        </div>
      )}
      <Failure
        error={
          update.error ||
          timeline.error ||
          attachments.error ||
          subscribe.error ||
          subscribers.error ||
          people.squads.error
        }
      />
      <div className="v3-issue-columns" data-inspector-open={true} data-chat-open={chatOpen} style={chatOpen && chatWidth.width ? {"--task-chat-width":chatWidth.width+"px"} as CSSProperties : undefined}>
        <div className="v3-issue-main"><TimelineComposer key={item.id} heading="盖楼讨论与动态时间线" runs={visibleRuns} issue={item} entries={visibleEntries} people={people}
          patrol={patrol}
          taskReferences={lineage.live.data}
          onOpenTask={openReferencedTask}
          fileInput={deliveryFile}
          subscription={<div className="v3-subscribers">
            {notice && <button className="v3-reply-indicator" onClick={() => {
              const commentID = notice.details?.comment_id;
              if (commentID && locate(`comment-${commentID}`)) readNotice.mutate(notice.id);
            }}>{text("newReplies")}</button>}
            <button aria-pressed={!!subscribed} disabled={!subscribers.data || subscribe.isPending} onClick={() => subscribe.mutate()}>{subscribed ? "取消订阅" : "订阅"}</button>
            <button aria-label="任务订阅者" aria-expanded={showSubscribers} onClick={() => setShowSubscribers(!showSubscribers)}>＋</button>
            {showSubscribers && <fieldset><legend>任务订阅者</legend>
              {people.members.data?.filter(m => !archived || String(m.role) !== "guest").map(m => <label key={m.user_id}><input type="checkbox"
                disabled={!subscribers.data || changeSubscriber.isPending}
                checked={!!subscribers.data?.some(s=>s.user_type==="member" && s.user_id===m.user_id)}
                onChange={e=>changeSubscriber.mutate({id:m.user_id,add:e.target.checked})}/>{people.name(m.user_id)}</label>)}
              <Failure error={changeSubscriber.error || people.members.error}/>
              <button onClick={()=>setShowSubscribers(false)}>关闭</button>
            </fieldset>}
          </div>}>
          <div className="v3-issue-id">
            <FileText size={13}/>任务 <small>{item.identifier}</small>
            <Status value={item.status} label={options.find(option => option.value === item.status)?.label}/>
            {prereq && <span className="v4-task-prerequisite" data-ready={prereq === "前置条件：已就绪"} title={delivery?.prerequisiteReason}>{prereq}</span>}
            {executing && <span className="v4-task-executing">{activeRun && activeRun.status !== "running" ? "智能体等待执行" : "智能体执行中"}</span>}
          </div>
          {!archived && <IssueDeliveryActions key={item.id} id={item.id} status={item.status} hasProject={!!item.project_id}
            execution={executing ? {executor:people.name(item.assignee_id),owner:people.name(ownerMemberId),
              hasRun:!!activeRun, stopping:stopRun.isPending, error:stopRun.error,
              onStop:activeRun ? ()=>stopRun.mutate(activeRun.id) : undefined} : undefined}/>}
          {editingTitle ? <Input className="v3-issue-inline-title" aria-label="编辑任务标题" autoFocus value={title} onChange={e=>setTitle(e.target.value)}
            onKeyDown={e=>{
              if(e.nativeEvent.isComposing)return;
              if(e.key==="Enter")e.currentTarget.blur();
              if(e.key==="Escape"){e.preventDefault();discardTitle.current=true;setEditingTitle(false);}
            }}
            onBlur={()=>{if(discardTitle.current)return;const next=title.trim();if(next && next!==item.title)update.mutate({patch:{title:next,title_base:item.title,expected_revision:editingRevision}});else setEditingTitle(false);}}/>
            : <h1 aria-label={item.title}><button aria-label="编辑任务标题" onClick={()=>{discardTitle.current=false;setEditingRevision(item.revision);setTitle(item.title);setEditingTitle(true);}}>{item.title}</button></h1>}
          <div className="v4-task-summary" aria-label="任务分工与来源">
            <span><UserRound size={13}/>负责人 <strong>{ownerMemberId ? people.name(ownerMemberId) : "未分配"}</strong></span>
            <span data-automated={automated}>{automated ? <Bot size={13}/> : <UserRound size={13}/>}执行者 <strong>{item.assignee_id ? people.name(item.assignee_id) : "未分配"}</strong></span>
            <span><FileText size={13}/>交付物 <strong>{timeline.isSuccess ? `${deliverablesCount} 份` : "—"}</strong></span>
            {!archived && <IssueSource data={source} mode="summary" />}
          </div>
          {source.backgroundSummary && <details className="v4-task-deliverables v4-task-background" open>
            <summary><BookOpen size={15}/>立项背景摘要<small>群聊转任务时自动固化，确保下游协作者无须翻群也能看清前因后果</small></summary>
            <p>{source.backgroundSummary}</p>
          </details>}
          <section className="v3-issue-brief">
            {editingBody ? <textarea className="v3-issue-description-editor" autoFocus aria-label="编辑任务描述"
              value={description} readOnly={update.isPending} onChange={e=>setDescription(e.target.value)} onBlur={saveBody}
              onKeyDown={e=>{
                if(e.nativeEvent.isComposing || update.isPending)return;
                if(e.key==="Escape"){e.preventDefault();e.stopPropagation();discardBody.current=true;update.reset();setEditingBody(false);}
                if(e.key==="Enter" && (e.metaKey||e.ctrlKey)){e.preventDefault();e.currentTarget.blur();}
              }}/>
              : <TaskRequirements issue={item} onEdit={()=>{update.reset();discardBody.current=false;beginDescription();setEditingBody(true)}}/>}
            <div className="team-input-files">
              {attachments.data
                ?.filter((a) => !a.comment_id)
                .map((a) => (
                  <FileButton key={a.id} file={a}/>
                ))}
            </div>
            <IssueFollowup issue={item} part="links"
              onAttach={archived ? undefined : () => taskFile.current?.click()} attaching={uploadTaskFiles.isPending}/>
          </section>
          {!archived && <>
            <input type="file" hidden multiple ref={taskFile} onChange={event => {
              const files = Array.from(event.currentTarget.files || []);
              event.currentTarget.value = "";
              if (files.length) uploadTaskFiles.mutate(files);
            }}/>
            <Failure error={uploadTaskFiles.error}/>
          </>}
          {!archived && item.project_id && <TaskProjectContext issue={item} data={lineage} openBlueprint={openBlueprint}/>}
          <section className="v4-task-deliverables v4-task-outputs">
            <header><FileText size={15}/>交付物清单 <small>{deliverablesCount}</small>
              {!archived && <button type="button" disabled={uploadTaskFiles.isPending} title="添加到评论，发送后计入交付物" onClick={() => deliveryFile.current?.click()}>上传交付物</button>}
            </header>
            <TaskArtifacts
              runs={visibleRuns}
              entries={visibleEntries}
              hideOutputHeading
              inputs={[]}
              flatVersions
            />
            {!archived && <Failure error={deliveryError}/>}
            {receipts.length > 0 && <section className="team-artifacts">
              <h3><FileText size={17}/>外发凭证</h3>
              {receipts.map(receipt => <article className="team-output" key={receipt.id}>
                {receipt.url?.startsWith("https://") && <a href={receipt.url} target="_blank" rel="noreferrer">打开外发凭证</a>}
                {receipt.attachmentId && receipt.filename && <FileButton file={{id:receipt.attachmentId,filename:receipt.filename}}/>}
                {!receipt.attachmentId && !receipt.url && <span>截图已移除</span>}
                <span>{receipt.senderName || "任务负责人"} · {new Date(receipt.sentAt).toLocaleString("zh-CN")}</span>
              </article>)}
            </section>}
          </section>
          {!archived && <IssueDeliveryHistory data={delivery} pending={item.status==="in_review"} memberName={people.name}/>}
          </TimelineComposer>
        </div>
        <aside id="v3-task-detail-rail" className="v3-issue-inspector">
          {chatOpen && <>
            <SidebarResize side="right" controls="v3-task-detail-rail" label="调整任务聊天宽度" setWidth={chatWidth.setWidth} save={chatWidth.save}/>
            <SidePanel key={id} ws={workspace.id} kind={archived ? "archived-issue" : "issue"} issue={item} id={id}
              context={{title:item.title,links:visibleEntries.filter(entry=>entry.type==="comment").flatMap((entry,index)=>entry.deleted_at ? [] : [{
                id:entry.id,label:`定位 ${index+1}楼`,open:()=>locate(`comment-${entry.id}`),
              }])}}
              taskContext={{
                projectId: sourceProject.data?.id,
                projectTitle: sourceProject.data?.title,
                hasBackground: !!source.backgroundSummary,
                deliveries:timeline.isSuccess ? deliverablesCount : undefined,
              }}
              close={() => setChatIssueId("")}/>
          </>}
          <Action className="v4-task-companion-card" aria-label="打开伴随助手" data-guide-target="task-companion" onClick={() => setChatIssueId(id)}>
            <Sparkles size={18}/><span>伴随助手 · AI 梳理进展<small>结合当前任务资料随时提问 · 对话仅你可见、自动保存</small></span><ChevronRight size={15}/>
          </Action>
          {archived ? <section className="v3-issue-source"><h3>任务来源</h3><p>没有来源会话</p></section> : <IssueSource data={source}/>}
          <section className="v3-issue-fields"><h2>任务属性与分工</h2>
          <Field label="状态">
            <Picker
              label={text("state")}
              value={item.status}
              options={options.filter(option => option.value === item.status ||
                (option.value !== "cancelled" && (!archived || option.value !== "blocked")))}
              onChange={(status) => status === "blocked" && status !== item.status
                ? setBlockIssueId(item.id)
                : update.mutate({ patch: { status } })}
              disabled={update.isPending}
            />
            {taskBlockReason(item) && <p role="status">阻塞原因：{taskBlockReason(item)}</p>}
            {blockIssueId === item.id && <TaskBlockReasonDialog onClose={() => setBlockIssueId(undefined)}
              onSave={block_reason => update.mutateAsync({ patch: { status: "blocked", block_reason } })}/>}
          </Field>
          <div className="v4-task-assignment">
          <Field label={<><UserRound size={13}/>负责人</>}>
            <Picker
              label="负责人"
              value={ownerValue}
              options={people.memberOptions}
              selectedLabel={people.name(ownerMemberId)}
              onChange={(v) => {
                const memberId = v.startsWith("member:") ? v.slice(7) : v;
                if (!memberId) return;
                update.mutate({ patch: { owner_member_id: memberId } });
              }}
              disabled={update.isPending || archived}
            />
          </Field>
          <div className="v3-issue-executor">
            <span>{automated ? <Bot size={13}/> : <UserRound size={13}/>}执行者</span>
            <div className="v3-issue-executor-controls">
              <Picker
                label="执行者"
                value={executorValue}
                options={people.executorOptions}
                selectedLabel={item.assignee_id ? people.name(item.assignee_id) : "无执行人"}
                onChange={changeExecutor}
                disabled={executorLocked}
              />
              <button type="button" className="v3-issue-same-owner"
                disabled={executorLocked || executorValue === ownerValue || !people.memberOptions.some(option => option.value === ownerValue)}
                onClick={() => changeExecutor(ownerValue)}>同负责人</button>
            </div>
          </div>
          {!archived && <IssueReviewSetting id={item.id} status={item.status} automated={automated}/>}
          </div>
          <TaskProperties issue={item}/>
          {!archived && <TaskCancellation id={id}/>}
          {!archived && <details className="v3-inspector-section"><summary>唤醒与提醒</summary><IssueFollowup key={item.id} issue={item} part="actions" activePanel={followupPanel} onPanelChange={setFollowupPanel}/></details>}
          <details className="v3-inspector-section v3-inspector-log"><summary>执行日志</summary>
          <section className="v3-inspector-execution" aria-label="执行记录">
          <header className="v3-inspector-section-heading">
            <h2>执行记录 <small>{archived ? 0 : runs.data ? visibleRuns.length : "—"}</small></h2>
            <button type="button" className="v3-inspector-icon" aria-label="运行智能体" title="运行智能体" disabled={!canRun}
              onClick={() => setFollowupPanel("run")}><Play size={15}/></button>
          </header>
          <TaskRunMetrics runs={visibleRuns}/>
          {(archived || runs.data) && !visibleRuns.length && <p className="v3-inspector-empty">暂无执行记录</p>}
          {!archived && <><IssueRunHistory issueId={id} canRun={canRun} onRetry={()=>setFollowupPanel("run")}/>
          <IssueExecutionStatus runs={visibleRuns}/>
          <RunList
            issueId={id}
            people={people}
            runs={visibleRuns}
            error={runs.error}
            entries={visibleEntries}
          />
          </>}
          </section>
          </details>
          </section>
        </aside>
      </div>
      {edit && (
        <Modal title={text("editTask")} onClose={() => setEdit(false)}>
          <Field label={text("taskTitle")}>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={text("requirements")}>
            <Textarea
              rows={10}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          {projectRequirements !== null && (
            <Field label={text("project.requirements")}>
              <Textarea
                rows={5}
                value={projectRequirements}
                onChange={(e) => setProjectRequirements(e.target.value)}
              />
            </Field>
          )}
          <Failure error={update.error} />
          <Action
            primary
            disabled={update.isPending || !title.trim()}
            onClick={() =>
              update.mutate({
                patch: {
                  title,
                  title_base: item.title,
                  expected_revision: editingRevision,
                  description: joinProjectRequirements(
                    description,
                    projectRequirements,
                  ),
                  description_base: item.description || "",
                },
              })
            }
          >
            {text("save")}
          </Action>
        </Modal>
      )}
    </section>
  );
}
