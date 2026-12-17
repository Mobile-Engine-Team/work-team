import { HostedModelPicker, hostedModelName } from "./hosted-model-picker";
import { readModelCatalog } from "./model-catalog-api";
import {saveToolChanges,AgentResourcePicker,emptyAgentResources,prepareAgentResources,resourcesForAgent} from "./agent-resources";
import {useWorkModelReadiness} from "../workbench/model-availability";
import { AssignedWork } from "./assigned-work";
import { AvatarArtwork, WorkspaceAvatar } from "./workspace-avatar";
import { machineKey, RuntimeDirectory } from "./runtime-directory";
import { Directory, type DirectoryItem } from "./directory";
import { ChatEntry } from "./agent-chat";
import { useSearchParams } from "react-router-dom";
import {
  settingsRuntimeList,
  isWorkspaceShared,
} from "./settings-scope";
import { AgentCreate } from "./agent-create";
import { AgentDelete } from "./agent-delete";
import { UserActionError } from "./action-error";
import { AgentProbe } from "./agent-probe";
import type { Agent, AgentRuntime } from "@multica/core/types";
import { ModelPicker } from "./model-picker";
import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { Cpu, Users, Bot, Plus } from "../icons";
import { teamApi, text, useTeam, useTeamQuery, useTeamAction } from "./client";
import {
  Action,
  Empty,
  Field,
  Input,
  Textarea,
  Picker,
  Modal,
  Failure,
  Status,
  Avatar,
} from "./ui";
import { useTeamPeople } from "./tasks";
import { memberPrimary, memberSecondary } from "./member-display";
import { RoomTaskComposer } from "./room-task";
import { Archive, ChevronLeft, ChevronRight, Copy, Link2, MessageCircle, MoreHorizontal, PanelRight, Pencil, SlidersHorizontal, Sparkles } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidePanel } from "./work-tools";
import { readTeamDaemon } from "./desktop";
const agentSettingsTabs = [
  ["general", "通用"], ["access", "访问权限"], ["env", "环境变量"], ["args", "自定义参数"],
] as const;
type AgentSettingsTab = typeof agentSettingsTabs[number][0];
type EnvironmentRow = { id: string; name: string; value: string };

export function TeamSettings({
  section,
  embedded = false,
}: {
  section: "agents" | "space" | "runtime";
  embedded?: boolean;
}) {
  const { workspace, user } = useTeam();
  const readiness = useWorkModelReadiness(section === "agents");
  const workReady = readiness?.modelReady;
  const [params, setParams] = useSearchParams();
  const [showProperties, setShowProperties] = useState(true);
  const [avatar, setAvatar] = useState(""),
    [loadingAvatar, setLoadingAvatar] = useState(false);
  const [concurrency, setConcurrency] = useState(6);
  const [starters, setStarters] = useState<{ label: string; prompt: string }[]>(
    [],
  );
  const selected = params.get("agent");
  const scope = params.get("scope") || "全部智能体";
  const showArchived = section === "agents" && scope === "已归档";
  const archive = useTeamQuery(
    ["agents", "archived"],
    () =>
      teamApi.listAgents({
        workspace_id: workspace.id,
        include_archived: true,
      }),
    showArchived,
  );
  const restore = useTeamAction((id: string) => teamApi.restoreAgent(id));
  const people = useTeamPeople();
  const runtimes = useTeamQuery(["runtimes"], () =>
    teamApi.listRuntimes({ workspace_id: workspace.id }),
  );
  const daemon = useTeamQuery(["daemon"], readTeamDaemon);
  const availableRuntimes = settingsRuntimeList(runtimes.data ?? [], user.id);
  const endpointOwner = runtimes.data?.find(
    (r) => r.daemon_id === daemon.data?.daemonId,
  )?.owner_id;
  const agents = showArchived
    ? (archive.data || []).filter(
        (a) => a.archived_at && a.owner_id === user.id,
      )
    : (people.agents.data || []).filter(
        (a) =>
          !a.archived_at &&
          (a.system_key !== "mobilework" || !a.owner_id),
      );
  const selectedAgent = agents.find((a) => a.id === selected);
  const privateIdentity = !!selectedAgent && selectedAgent.permission_mode==="private" && selectedAgent.owner_id!==user.id;
  const privateIssueIdentity = people.issueAgentIdentities.data?.some((agent) => agent.id === selected);
  const current = privateIdentity ? undefined : selectedAgent;
  const activity = useTeamQuery(["agents", "activity-30d"],
    () => teamApi.getWorkspaceAgentActivity30d(), section === "agents" && !!current && showProperties);
  // The API buckets terminal runs by UTC completion date, including today.
  const week = new Date();
  week.setUTCHours(0, 0, 0, 0);
  week.setUTCDate(week.getUTCDate() - 6);
  const weekCount = activity.data?.reduce((sum, bucket) =>
    bucket.agent_id === current?.id && Date.parse(bucket.bucket_at) >= week.getTime() ? sum + bucket.task_count : sum, 0);
  const ownerName = (id: string | null) =>
    memberPrimary(people.members.data?.find((m) => m.user_id === id)) ||
    text("unknownOwner");
  const runtimeOf = (a: Agent) =>
    runtimes.data?.find((r) => r.id === a.runtime_id);
  const squads=(people.squads.data||[]).filter(s=>!s.archived_at);
  const partial=squads.filter(s=>(s.member_count||0)>(s.member_preview?.length||0));
  const memberships=useTeamQuery(["squads","directory-members",partial.map(s=>[s.id,s.updated_at])],async()=>{
    const groups=await Promise.all(partial.map(async s=>[s.id,await teamApi.listSquadMembers(s.id)] as const));
    return Object.fromEntries(groups);
  },section==="agents"&&partial.length>0);
  const squadsFor = (agentId: string) => squads.filter(s =>
    s.leader_id === agentId || (memberships.data?.[s.id] || s.member_preview)?.some(m => m.member_type === "agent" && m.member_id === agentId)
  );
  const squadCount = (agentId: string) => partial.length && !memberships.data ? undefined : squadsFor(agentId).length;
  const catalog = useTeamQuery(["model-catalog"],()=>readModelCatalog(workspace.id),section==="agents");
  const agentTools = useTeamQuery(["agent-mcp",current?.id],()=>teamApi.listAgentMcpServers(current!.id),!!current && !current.system_key);
  const mounted = [...(agentTools.data??[]).filter(t=>t.enabled).map(t=>t.name),...(current?.skills??[]).filter(s=>s.enabled!==false).map(s=>s.name)];
  const directoryAgents = section === "agents" && !selected && !showArchived
    ? agents.filter(agent => !agent.system_key && (scope !== "我的" || agent.owner_id === user.id))
    : [];
  const directoryTools = useQueries({
    queries: directoryAgents.map(agent => ({
      queryKey: ["team", workspace.id, "agent-mcp", agent.id],
      queryFn: () => teamApi.listAgentMcpServers(agent.id),
    })),
  });
  const toolsByAgent = new Map(directoryAgents.map((agent, index) => [agent.id, directoryTools[index].data]));
  const entries: DirectoryItem[] = agents.map((a) => {
    const rt = runtimeOf(a),
      builtin = a.system_key === "mobilework";
    const mineWork = builtin && a.owner_id === user.id;
    const hosted = !!readiness?.platformNode && a.runtime_id === readiness.platformNode.agentId;
    const online = builtin
      ? a.owner_id
        ? mineWork
          ? workReady === true || (rt?.status || a.runtime_availability) === "online"
          : (rt?.status || a.runtime_availability) === "online"
        : workReady
      : hosted ? readiness?.platformReady : (rt?.status || a.runtime_availability) === "online";
    const teamWork = builtin && !a.owner_id;
    const workOwner =
      builtin && a.owner_id
        ? a.owner_id === user.id
          ? "我"
          : ownerName(a.owner_id)
        : "";
    return {
      id: a.id,
      squadCount:squadCount(a.id),
      name: builtin ? (teamWork ? "团队助手" : workOwner ? `${workOwner}的 Work 助手` : a.name) : a.name,
      avatar: a.avatar_url,
      description: teamWork ? "" : a.description,
      owner: a.owner_id ? (a.owner_id === user.id ? "我" : ownerName(a.owner_id)) : builtin ? "系统" : ownerName(a.owner_id),
      mine: a.owner_id === user.id,
      first: builtin && a.runtime_id === a.id
        ? "Work 服务"
        : hosted ? "团队云端执行节点" : rt?.custom_name || rt?.name || "未绑定执行端",
      second: teamWork || hosted || a.model?.startsWith("team-model:") ? hostedModelName(catalog.data,a.model) : a.model || text("modelDefault"),
      visibility: builtin ? undefined
        : isWorkspaceShared(a) ? "团队共享" : a.permission_mode === "public_to" ? "指定成员" : "仅自己可用 · 私有",
      capabilities: builtin ? undefined : [...new Set([
        ...(a.skills ?? []).filter(skill => skill.enabled !== false).map(skill => skill.name),
        ...(toolsByAgent.get(a.id) ?? []).filter(tool => tool.enabled === true).map(tool => tool.name),
      ])],
      status: a.archived_at ? "已归档" : online === undefined ? "状态未知" : online ? "在线" : "离线",
      archived: !!a.archived_at,
      builtin,
    };
  });
  const [configAssistant, setConfigAssistant] = useState<string>();
  const here = (id?: string, group = scope) => {
    setConfigAssistant(undefined);
    setParams({ view: "agents", scope: group, ...(id ? { agent: id } : {}) });
  };
  const [createTrigger, setCreateTrigger] = useState<{ target: HTMLElement | null; instructions?:string } | null>(()=>section==="agents" && params.has("mount") ? {target:null}:null);
  const newAgent = (target: HTMLElement) => setCreateTrigger({ target });
  const endpointMismatch = !!endpointOwner && endpointOwner !== user.id;
  const runtimeLabel = (r: AgentRuntime) =>
    `${r.custom_name || r.name} · ${ownerName(r.owner_id)} · ${r.daemon_id === daemon.data?.daemonId ? text("thisClient") : text("otherEndpoint")} · ${text(`status.${r.status}`)}`;
  const [editId, setEditId] = useState<string | null>(null);
  const [mode, setMode] = useState<"agent" | "invite" | null>(null);
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [runtime, setRuntime] = useState("");
  const [resources,setResources]=useState(emptyAgentResources);
  const [model, setModel] = useState("");
  const selectedRuntime = runtimes.data?.find((item) => item.id === runtime);
  const [email, setEmail] = useState("");
  const [access, setAccess] = useState("private");
  const [grants, setGrants] = useState<string[]>([]);
  const [description, setDescription] = useState("");
  const [tab, setTab] = useState<AgentSettingsTab>("general");
  const [assign, setAssign] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);
  const [avatarTarget, setAvatarTarget] = useState<Agent | null>(null);
  const [instructionsTarget, setInstructionsTarget] = useState<Agent | null>(null);
  const [settingsName, setSettingsName] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState<EnvironmentRow[] | null>(null);
  const [envDirty, setEnvDirty] = useState(false);
  const fixedTeamWork = workspace.kind === "team" && !!editId && current?.id === editId && current.system_key === "mobilework";
  const privateWorkRuntime = !fixedTeamWork && current?.system_key === "mobilework" && current?.runtime_id !== runtime && selectedRuntime?.visibility === "private";
  const ownPrivateWorkRuntime = privateWorkRuntime && selectedRuntime?.owner_id === user.id;
  const [validated, setValidated] = useState(false);
  const [discardSettings, setDiscardSettings] = useState(false);
  const [initialSettings, setInitialSettings] = useState("");
  const fingerprint = (...fields: unknown[]) => JSON.stringify(fields);
  const clipboard = useTeamAction((value: string) => navigator.clipboard.writeText(value));
  const unlock = useTeamAction(async (id: string) => {
    const data = await teamApi.getAgentEnv(id);
    return Object.entries(data.custom_env || {}).map(([name, value]) => ({ id: crypto.randomUUID(), name, value }));
  });
  const openAgent = (agent: Agent, copy = false, page: AgentSettingsTab = "general") => {
    save.reset();
    unlock.reset();
    const initialName = agent.name + (copy ? " 副本" : "");
    const initialAccess = copy ? "private" : isWorkspaceShared(agent) ? "workspace" : agent.permission_mode === "public_to" ? "members" : "private";
    const initialGrants = copy ? [] : agent.invocation_targets.flatMap(t => t.target_type === "member" && t.target_id ? [t.target_id] : []);
    setInitialSettings(fingerprint(initialName, agent.description || "", agent.avatar_url || "", agent.max_concurrent_tasks || 6, agent.conversation_starters || [], agent.runtime_id || "", agent.model || "", initialAccess, [...initialGrants].sort(), (agent.custom_args || []).join("\n")));
    setSettingsName(agent.name);
    setTab(page);
    setArgs((agent.custom_args || []).join("\n"));
    setEnv(null);
    setEnvDirty(false);
    setValidated(false);
    setAvatar(agent.avatar_url || "");
    setConcurrency(agent.max_concurrent_tasks || 6);
    setStarters(agent.conversation_starters || []);
    setEditId(copy ? null : agent.id);
    setName(initialName);
    setInstructions(agent.instructions || "");
    setResources({...resourcesForAgent(agent),dirty:copy});
    setDescription(agent.description || "");
    setRuntime(agent.runtime_id || "");
    setModel(agent.model || "");
    setAccess(initialAccess);
    setGrants(initialGrants);
    setMode("agent");
  };
  const role = people.members.data?.find((m) => m.user_id === user.id)?.role;
  const invites = useTeamQuery(
    ["invitations"],
    () => teamApi.listWorkspaceInvitations(workspace.id),
    role === "owner" || role === "admin",
  );
  const [invited, setInvited] = useState("");
  const closeSettings = () => {
    setDiscardSettings(false);
    setMode(null);
    setEnv(null);
    unlock.reset();
  };
  const requestCloseSettings = () => {
    if (save.isPending || unlock.isPending) return;
    const dirty = envDirty || resources.dirty || Object.keys(resources.tools??{}).length>0 || initialSettings !== fingerprint(name, description, avatar, concurrency, starters, runtime, model, access, [...grants].sort(), args);
    if (mode === "agent" && dirty) setDiscardSettings(true);
    else closeSettings();
  };
  const envNames = (env || []).map(row => row.name.trim());
  const envError = envDirty && (
    envNames.some(key => !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) ? "变量名只能使用字母、数字和下划线，且不能以数字开头" :
    new Set(envNames).size !== envNames.length ? "变量名不能重复" : ""
  );
  const editProblem = privateWorkRuntime && !ownPrivateWorkRuntime ? "请让执行端所有者先将它共享给本工作区。" : !name.trim() ? "请输入名称" :
    !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 50 ? "并发数必须为 1–50 的整数" :
    starters.some(s => !s.label.trim() || !s.prompt.trim()) ? "请填写完整的对话开场" :
    !runtime && !editId ? "请选择运行时" :
    access === "members" && !grants.length ? "请选择至少一位成员" : envError || "";
  const identitySave = useTeamAction(async ({id, field}: {id:string; field:"avatar"|"instructions"}) => {
    await teamApi.updateAgent(id, field === "avatar" ? {avatar_url: avatar} : {instructions});
    setAvatarTarget(null);
    setInstructionsTarget(null);
  });
  const save = useTeamAction(async () => {
    if (mode === "invite") {
      const recipient = email.trim().toLowerCase();
      await teamApi.createMember(workspace.id, {
        ...(recipient.includes("@") ? {email:recipient} : {username:recipient}),
        role: "member",
      });
      setInvited(email);
    } else {
      const resourcePatch:Partial<Awaited<ReturnType<typeof prepareAgentResources>>>=resources.dirty?prepareAgentResources(resources):{};
      const data = {
        ...resourcePatch,
        avatar_url: avatar,
        max_concurrent_tasks: concurrency,
        conversation_starters: starters,
        name,
        instructions,
        description: description.trim(),
        ...(runtime ? { runtime_id: runtime } : {}),
        model: model.trim(),
        permission_mode:
          access === "private" ? ("private" as const) : ("public_to" as const),
        invocation_targets:
          access === "workspace"
            ? [{ target_type: "workspace" as const }]
            : access === "members"
              ? grants.map((target_id) => ({
                  target_type: "member" as const,
                  target_id,
                }))
              : [],
      };
      const custom_args = args.split("\n").map(arg => arg.trim()).filter(Boolean);
      if (editId) {
        const original = agents.find(a => a.id === editId);
        const patch = {
          ...(original?.avatar_url !== (avatar || null) ? { avatar_url: avatar } : {}),
          ...(original?.max_concurrent_tasks !== concurrency ? { max_concurrent_tasks: concurrency } : {}),
          ...(JSON.stringify(original?.conversation_starters || []) !== JSON.stringify(starters) ? { conversation_starters: starters } : {}),
          ...(original?.name !== name.trim() ? { name: name.trim() } : {}),
          ...((original?.description || "") !== data.description ? { description: data.description } : {}),
          ...(runtime && original?.runtime_id !== runtime ? { runtime_id: runtime } : {}),
          ...((original?.model || "") !== data.model ? { model: data.model } : {}),
          ...(JSON.stringify(original?.custom_args || []) !== JSON.stringify(custom_args) ? { custom_args } : {}),
          ...(original?.permission_mode !== data.permission_mode ||
            (access === "workspace" && (!original || !isWorkspaceShared(original))) ||
            (access === "members" && (!original || isWorkspaceShared(original) ||
              JSON.stringify([...grants].sort()) !== JSON.stringify(original.invocation_targets.map(x => x.target_id).sort())))
            ? { permission_mode: data.permission_mode, invocation_targets: data.invocation_targets } : {}),
        };
        // Work has no personal owner; binding your own private endpoint shares
        // it for workspace Work by default — no extra confirmation step.
        if (ownPrivateWorkRuntime) {
          await teamApi.updateRuntime(runtime, {visibility:"public", shared_with:[]});
        } else if (privateWorkRuntime) {
          throw new UserActionError("请让执行端所有者先将它共享给本工作区。");
        }
        if (Object.keys(patch).length) {
          try { await teamApi.updateAgent(editId, patch); }
          catch (error) {
            if (!ownPrivateWorkRuntime) throw error;
            await runtimes.refetch();
            throw new UserActionError("执行端已共享，但智能体设置未保存。请重试保存；也可以在运行时设置中撤销共享。");
          }

          await people.agents.refetch();
        }
        if(resources.dirty && "skill_ids" in resourcePatch) await teamApi.setAgentSkills(editId,{skill_ids:resourcePatch.skill_ids||[]});
        await saveToolChanges(editId,resources);
        if (envDirty && env) {
          await teamApi.updateAgentEnv(editId, {custom_env: Object.fromEntries(env.map((row, i) => [envNames[i], row.value]))});
        }
      } else {
        const created = await teamApi.createAgent({ ...data, custom_args, runtime_id: runtime });
        here(created.id, "全部智能体");
      }
    }
    closeSettings();
    setName("");
    setInstructions("");
  });
  return (
    <>
      {!embedded && section !== "agents" && (
        <div className="team-toolbar">
          <div>
            <h1>{section === "space" ? "协作空间" : "运行时"}</h1>
            {section === "space" && (
              <p>
                {workspace.name} · {workspace.slug}
              </p>
            )}
          </div>
        </div>
      )}
      <Failure
        error={people.agents.error || people.members.error || runtimes.error}
        retry={() => {
          void people.agents.refetch();
          void people.members.refetch();
          void runtimes.refetch();
        }}
      />
      {invited && (
        <p role="status">
          {text("invitationSent")} · {invited}
        </p>
      )}
      {section === "space" && (
        <section className="team-settings-section">
          <div className="team-toolbar">
            <h3>
              <Users size={18} />
              {text("members")}
            </h3>
            {(role === "owner" || role === "admin") && (
                <Action onClick={() => setMode("invite")}>
                  <Plus size={16} />
                  {text("invite")}
                </Action>
              )}
          </div>
          <Failure error={invites.error} />
          {invites.data
            ?.filter((i) => i.status === "pending")
            .map((i) => (
              <div className="team-setting-row" key={i.id}>
                <span>{i.invitee_email}</span>
                <span className="team-spacer" />
                <span>{text("invitationPending")}</span>
              </div>
            ))}
          {people.members.data?.map((m) => (
            <div className="team-setting-row" key={m.id}>
              <Avatar name={memberPrimary(m) || m.email} />
              <div>
                <strong>{memberPrimary(m) || m.email}</strong>
                <small>{memberSecondary(m) ? `${memberSecondary(m)} · ${m.email}` : m.email}</small>
              </div>
              <span className="team-spacer" />
              <span>{text(`role.${m.role}`)}</span>
            </div>
          ))}
        </section>
      )}
      {section === "runtime" && <RuntimeDirectory runtimes={availableRuntimes} agents={agents}
        ownerName={ownerName} manage={role==="owner" || role==="admin"} loading={runtimes.isPending}/>}
      {section === "agents" && (
        <>
          <Failure error={archive.error || restore.error} />
          {!selected ? (
            <Directory
              kind="智能体"
              teamAgents
              items={[...entries].sort((a,b)=>Number(!!a.builtin)-Number(!!b.builtin))}
              scope={scope}
              onScope={(v) => here(undefined, v)}
              onCreate={newAgent}
              onAssist={!showArchived && role
                ? () => setConfigAssistant(workspace.id) : undefined}
              onOpen={(id) => here(id)}
              loading={
                showArchived ? archive.isPending : people.agents.isPending
              }
            />
          ) : !current ? (
            <div>
              <Action onClick={() => here()}>返回智能体</Action>
              <Empty>
                {people.agents.isPending || (showArchived && archive.isPending)
                  ? "加载中…"
                  : privateIdentity || privateIssueIdentity ? "私有智能体仅创建者可查看配置" : "未找到智能体"}
              </Empty>
            </div>
          ) : (() => {
            const builtin = current.system_key === "mobilework";
            const manageable = !current.archived_at && (current.permission_mode==="private"
              ? current.owner_id===user.id
              : role==="owner" || role==="admin");
            const item = entries.find(i => i.id === current.id);
            const rt = runtimeOf(current);
            const provider = rt?.provider;
            const isHostedAgent = !current.system_key && current.runtime_id === readiness?.platformNode?.agentId;
            const providerLabel = isHostedAgent ? "MobileWork 云端" : provider === "mobilework" ? "Work 服务" : provider === "codex" ? "Codex" : rt?.name;
            const teams = squadsFor(current.id);
            const permission = current.system_key === "mobilework" || isWorkspaceShared(current) ? "整个工作区" : current.permission_mode === "public_to" ? "指定成员" : "仅自己";
            const openAvatar = () => { identitySave.reset(); setAvatar(current.avatar_url || ""); setAvatarTarget(current); };
            const openInstructions = () => { identitySave.reset(); setInstructions(current.instructions || ""); setInstructionsTarget(current); };
            const assignWork = () => setAssign(current.id);
            return <section className="team-squad-detail team-agent-detail" key={current.id}>
              <div className="team-squad-toolbar">
                <div className="team-squad-breadcrumb"><button type="button" onClick={() => here()}><ChevronLeft size={15}/>智能体</button><span>/</span><strong>{current.name}</strong></div>
                <div className="team-actions">
                  {current.archived_at ? <Action size="sm" disabled={restore.isPending} onClick={() => restore.mutate(current.id, {onSuccess:() => here(undefined, "全部智能体")})}>恢复</Action> : <>
                    {current.system_key === "mobilework" ? <Action size="sm" aria-label="发起对话" onClick={() => setParams({ view: "workbench", from: "agent" })}><MessageCircle size={15}/>对话</Action> : people.allowed(current) && <ChatEntry agent={current.id} title={current.name} compact/>}
                    {manageable && <Action size="sm" onClick={() => setConfigAssistant(current.id)}><Sparkles size={15}/>AI 辅助完善配置</Action>}
                    {manageable && <Action size="sm" aria-label="编辑智能体" title="编辑智能体" onClick={() => openAgent(current)}><SlidersHorizontal size={15}/>编辑智能体</Action>}
                    {people.allowed(current) && <Action size="sm" primary onClick={assignWork}><Plus size={16}/>分配工作</Action>}
                  </>}
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<button type="button" className="team-squad-icon" aria-label="更多操作"/>}><MoreHorizontal size={17}/></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => clipboard.mutate(location.href)}><Link2 size={15}/>复制链接</DropdownMenuItem>
                      <DropdownMenuItem onClick={() => clipboard.mutate(current.id)}><Copy size={15}/>复制 ID</DropdownMenuItem>
                      {manageable && !builtin && <>
                        <DropdownMenuItem onClick={() => openAgent(current, true)}><Copy size={15}/>复制智能体</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setArchiving(current.id)}><Archive size={15}/>归档智能体</DropdownMenuItem>
                      </>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <button type="button" className="team-squad-icon" aria-label={showProperties ? "隐藏属性" : "显示属性"} aria-pressed={showProperties} onClick={() => setShowProperties(v => !v)}><PanelRight size={16}/></button>
                </div>
              </div>
              <Failure error={clipboard.error}/>
              {clipboard.isSuccess && <span className="sr-only" role="status">已复制</span>}
              <div className="team-squad-detail-grid" data-properties={showProperties}>
                <main className="team-squad-main">
                  <div className="team-squad-heading">
                    {manageable ? <button type="button" className="team-workspace-icon" aria-label="更换头像" onClick={openAvatar}><AvatarArtwork value={current.avatar_url} size={48} fallback={<Bot size={25} strokeWidth={1.7}/>}/></button>
                      : <span className="team-workspace-icon"><AvatarArtwork value={current.avatar_url} size={48} fallback={<Bot size={25} strokeWidth={1.7}/>}/></span>}
                    <div><h1>{current.name}</h1>{manageable ? <button type="button" className="team-squad-description" aria-label="编辑描述" onClick={() => openAgent(current)}>{current.description || "添加描述…"}</button> : current.description && <p className="team-squad-description">{current.description}</p>}</div>
                  </div>
                  {!current.archived_at && <AssignedWork key={current.id} id={current.id} recent showCurrent onAssign={assignWork}/>}
                  <section className="team-squad-section">
                    <div className="team-squad-section-title"><h2>工作指令与职责规范</h2>{manageable && <Action size="sm" aria-label="编辑指令" onClick={openInstructions}><Pencil size={15}/>编辑</Action>}</div>
                    <p className="team-agent-instructions">{current.instructions || "还没有指令。为智能体描述职责、工作方式和交付标准。"}</p>
                  </section>
                  {!builtin && <section className="team-squad-section">
                    <div className="team-squad-section-title"><h2>已挂载能力与工具 {mounted.length}</h2>{manageable && <Action size="sm" onClick={()=>openAgent(current)}>配置</Action>}</div>
                    <Failure error={agentTools.error}/>
                    <div className="mounted-resources">{mounted.map((item,i)=><span key={i}>{item}</span>)}{!mounted.length && !agentTools.isPending && !agentTools.error && "暂未挂载"}</div>
                  </section>}
                  <section className="team-squad-section">
                    <div className="team-squad-section-title"><h2>参与的小队</h2></div>
                    <Failure error={memberships.error} retry={() => void memberships.refetch()}/>
                    {teams.map(team => <button type="button" key={team.id} className="team-squad-work-row" onClick={() => setParams({view:"squads",squad:team.id})}>
                      <span><i className="team-agent-squad-avatar"><AvatarArtwork value={team.avatar_url} size={30} fallback={<Users size={17}/>}/></i>{team.name}</span><small>{team.leader_id === current.id ? "队长" : "成员"}<ChevronRight size={14}/></small>
                    </button>)}
                    {!teams.length && !memberships.isError && <p className="team-agent-squads-empty">{partial.length && memberships.isPending ? "加载中…" : "尚未加入小队"}</p>}
                  </section>
                </main>
                {showProperties && <aside className="team-squad-properties" aria-label="智能体属性">
                  <h2>属性</h2>
                  <dl>
                    <dt>状态</dt><dd><span className="team-agent-presence" data-online={item?.status === "在线"}>{item?.status}</span></dd>
                    <dt>所有者</dt><dd>{current.system_key ? "系统" : current.owner_id === user.id ? <><span className="team-agent-owner-mark">我</span>我</> : ownerName(current.owner_id)}</dd>
                    <dt>运行时</dt><dd>{rt && rt.daemon_id === daemon.data?.daemonId ? "本机 · " : ""}{item?.first}</dd>
                    <dt>Harness</dt><dd>{providerLabel || (current.runtime_id ? "不可见或未注册" : "未绑定")}</dd>
                    <dt>模型</dt><dd>{isHostedAgent || current.model?.startsWith("team-model:") ? hostedModelName(catalog.data,current.model) : current.model || text("modelDefault")}</dd>
                    <dt>访问权限</dt><dd>{manageable ? <button type="button" aria-label="编辑访问权限" onClick={() => openAgent(current, false, "access")}>{permission}</button> : permission}</dd>
                    <dt title="含今天在内，按 UTC 日期统计已结束的运行">运行（7 天）</dt>
                    <dd>{activity.isError ? <button type="button" onClick={() => void activity.refetch()}>重试</button> : weekCount === undefined ? "—" : `${weekCount} 次`}</dd>
                    <dt>创建者</dt><dd>{current.system_key ? "系统" : current.owner_id === user.id ? "我" : ownerName(current.owner_id)}</dd>
                    <dt>创建时间</dt><dd>{new Date(current.created_at).toLocaleDateString("sv-SE")}</dd>
                  </dl>
                  {manageable && <button type="button" className="team-agent-all-settings" onClick={() => openAgent(current)}>全部设置<ChevronRight size={14}/></button>}
                </aside>}
              </div>
              {manageable && configAssistant === current.id && <SidePanel
                key={current.id} ws={workspace.id} kind="agent-config" id={current.id} context={{title:current.name}}
                close={() => setConfigAssistant(undefined)}
                configDraft={value => {
                  identitySave.reset();
                  setInstructions(value);
                  setInstructionsTarget(current);
                  setConfigAssistant(undefined);
                }}/>}
              {archiving === current.id && manageable && <AgentDelete key={current.id} agent={current} onClose={() => setArchiving(null)} onArchived={() => here(undefined, "已归档")}/>}
              {assign === current.id && <RoomTaskComposer initialOwner={"agent:" + assign} onClose={() => setAssign(null)} onCreated={(_id, keepOpen) => { if (!keepOpen) setAssign(null); }}/>}
            </section>;
          })()}
        </>
      )}
      {section === "agents" && !selected && configAssistant === workspace.id && !showArchived && <SidePanel
        key={workspace.id} ws={workspace.id} kind="agent-directory" id={workspace.id} context={{title:"团队智能体目录"}}
        close={() => setConfigAssistant(undefined)}
        configDraft={value => {
          setConfigAssistant(undefined);
          setCreateTrigger({target:null,instructions:value});
        }}/>}
      {section === "agents" && createTrigger && <AgentCreate
        runtimes={availableRuntimes}
        unavailableMachineCount={new Set((runtimes.data ?? []).filter(r => r.provider !== "qoder_cloud").map(machineKey)).size - new Set(availableRuntimes.filter(r => r.provider !== "qoder_cloud").map(machineKey)).size}
        loading={runtimes.isPending}
        error={runtimes.error}
        retry={() => { void runtimes.refetch(); }}
        members={(people.members.data ?? []).filter(m => m.user_id !== user.id).map(m => ({ id: m.user_id, name: memberPrimary(m) || m.email }))}
        ownerName={ownerName}
        daemonId={daemon.data?.daemonId}
        manage={role === "owner" || role === "admin"}
        trigger={createTrigger.target}
        initialInstructions={createTrigger.instructions}
        initialResource={params.get("mount")||undefined}
        close={() => {setCreateTrigger(null);if(params.has("mount")) here();}}
        openAgent={(id) => { setCreateTrigger(null); here(id, "全部智能体"); }}
      />}
      {avatarTarget && <Modal title="更换头像" onClose={() => { if (!identitySave.isPending) setAvatarTarget(null); }}>
        <WorkspaceAvatar label="智能体头像" name={avatarTarget.name} value={avatar} onChange={setAvatar} reading={loadingAvatar} setReading={setLoadingAvatar}/>
        <Failure error={identitySave.error}/>
        <div className="team-agent-settings-actions"><Action onClick={() => setAvatarTarget(null)} disabled={identitySave.isPending}>取消</Action><Action primary disabled={loadingAvatar || identitySave.isPending} onClick={() => identitySave.mutate({id:avatarTarget.id,field:"avatar"})}>保存</Action></div>
      </Modal>}
      {instructionsTarget && <Modal title="编辑指令" onClose={() => { if (!identitySave.isPending) setInstructionsTarget(null); }}>
        <Field label="指令"><Textarea rows={8} value={instructions} onChange={e => setInstructions(e.target.value)}/></Field><Failure error={identitySave.error}/>
        <div className="team-agent-settings-actions"><Action onClick={() => setInstructionsTarget(null)} disabled={identitySave.isPending}>取消</Action><Action primary disabled={identitySave.isPending} onClick={() => identitySave.mutate({id:instructionsTarget.id,field:"instructions"})}>保存</Action></div>
      </Modal>}
      {mode && (
        <Modal
          title={mode === "agent" ? (editId ? "设置" : "复制智能体") : text("invite")}
          subtitle={mode === "agent" ? settingsName : undefined}
          className={mode === "agent" ? "team-agent-settings-dialog" : ""}
          onClose={requestCloseSettings}
        >
          {mode === "invite" ? (
            <Field label="用户名或邮箱">
              <Input
                type="text"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
          ) : (
            <div className="team-agent-settings-layout">
              <nav aria-label="智能体设置"><span>设置</span>{agentSettingsTabs.filter(([key]) => {
                const builtin = !!editId && current?.id === editId && current.system_key === "mobilework";
                if (key === "access" && builtin) return false;
                if ((key === "env" && !editId) || (fixedTeamWork && (key === "env" || key === "args"))) return false;
                return true;
              }).map(([key, label]) =>
                <button type="button" key={key} aria-current={tab === key ? "page" : undefined} onClick={() => { setTab(key); setValidated(false); }}>{label}</button>)}</nav>
              <section className="team-agent-settings-body" aria-label={agentSettingsTabs.find(([key]) => key === tab)?.[1]} key={tab}>
                <h2>{agentSettingsTabs.find(([key]) => key === tab)?.[1]}</h2>
                {tab === "general" && <>
                <h3>资料</h3>
                <div className="team-agent-settings-card team-agent-settings-fields">
              <WorkspaceAvatar
                label="智能体头像"
                name={name}
                value={avatar}
                onChange={setAvatar}
                reading={loadingAvatar}
                setReading={setLoadingAvatar}
              />
              <Field label={text("name")}>
                <Input value={name} onChange={(e) => setName(e.target.value)}
                  readOnly={current?.system_key === "mobilework" && !current.owner_id} />
              </Field>
              <Field label="描述">
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </Field>
              <fieldset>
                <legend>对话开场</legend>
                {starters.map((v, i) => (
                  <div key={i} className="team-field">
                    <Input
                      aria-label={"开场名称 " + (i + 1)}
                      maxLength={80}
                      value={v.label}
                      onChange={(e) =>
                        setStarters(
                          starters.map((s, j) =>
                            i === j ? { ...s, label: e.target.value } : s,
                          ),
                        )
                      }
                    />
                    <Textarea
                      aria-label={"开场提示 " + (i + 1)}
                      maxLength={4000}
                      value={v.prompt}
                      onChange={(e) =>
                        setStarters(
                          starters.map((s, j) =>
                            i === j ? { ...s, prompt: e.target.value } : s,
                          ),
                        )
                      }
                    />
                    <Action
                      onClick={() =>
                        setStarters(starters.filter((_, j) => j !== i))
                      }
                    >
                      移除开场
                    </Action>
                  </div>
                ))}
                {starters.length < 3 && (
                  <Action
                    onClick={() =>
                      setStarters([...starters, { label: "", prompt: "" }])
                    }
                  >
                    添加对话开场
                  </Action>
                )}
              </fieldset>
              </div>
              <h3>执行配置</h3>
              <div className="team-agent-settings-card team-agent-settings-fields">
              {fixedTeamWork ? <>
                <Field label={text("runtime")}><span>团队云端执行节点</span></Field>
                <Field label={text("model")}><span>平台模型</span></Field>
              </> : <>
              <Field label={text("runtime")}>
                <Picker
                  label={text("chooseRuntime")}
                  value={runtime}
                  options={[
                    ...availableRuntimes.filter(r => {
                      if (r.provider === "qoder_cloud") {
                        return r.id === current?.runtime_id;
                      }
                      return !editId || current?.system_key !== "mobilework" || ["mc", "mobilework"].includes(r.provider);
                    }).map((r) => ({
                      value: r.id,
                      label: runtimeLabel(r),
                      disabled: r.status !== "online" && r.id !== runtime,
                    })),
                    ...(editId &&
                    runtime &&
                    !availableRuntimes.some((r) => r.id === runtime)
                      ? [
                          {
                            value: runtime,
                            label: runtime===readiness?.platformNode?.agentId ? "团队云端执行节点" :
                              current?.system_key === "mobilework" &&
                              (current.id === runtime ||
                                selectedRuntime?.provider === "mobilework")
                                ? "Work 服务"
                                : text("boundOtherEndpoint"),
                            disabled: false,
                          },
                        ]
                      : []),
                  ]}
                  onChange={(id) => {
                    setRuntime(id);
                    setModel("");
                  }}
                />
              </Field>
              {ownPrivateWorkRuntime ? <p role="status">保存后会自动将此执行端共享给工作区，供 Work 使用。</p> : privateWorkRuntime ? <p role="status">此执行端为私有，请其所有者先共享给本工作区。</p> : null}
              {!availableRuntimes.length && <p>{text("enableFirst")}</p>}
              <div className="team-field">
                <span>{text("model")}</span>
                {(() => {
                  if (runtime && readiness?.platformNode?.agentId===runtime) return <HostedModelPicker value={model} onChange={setModel}/>;
                  const catalogRuntime =
                    selectedRuntime?.provider === "mobilework"
                      ? availableRuntimes.find(
                          (r) =>
                            r.provider === "mc" &&
                            r.status === "online" &&
                            !!daemon.data?.daemonId &&
                            r.daemon_id === daemon.data.daemonId &&
                            r.owner_id === user.id,
                        ) ||
                        availableRuntimes.find(
                          (r) => r.provider === "mc" && r.status === "online",
                        )
                      : selectedRuntime;
                  return (
                <ModelPicker
                  key={catalogRuntime?.id || runtime}
                  runtimeId={catalogRuntime?.id || runtime}
                  online={
                    catalogRuntime?.status === "online" ||
                    (selectedRuntime?.provider === "mobilework" && workReady === true)
                  }
                  provider={catalogRuntime?.provider || selectedRuntime?.provider}
                  local={
                    !!daemon.data?.daemonId &&
                    catalogRuntime?.daemon_id === daemon.data.daemonId &&
                    catalogRuntime?.owner_id === user.id
                  }
                  value={model}
                  onChange={setModel}
                />
                  );
                })()}
              </div>
              </>}
              {!fixedTeamWork && <AgentResourcePicker value={resources} onChange={setResources} disabled={save.isPending} agentId={editId || undefined}/>}
              <Field label="并发任务数">
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Number(e.target.value))}
                />
              </Field>
              </div>
              {!fixedTeamWork && runtime!==readiness?.platformNode?.agentId && editId && current?.id === editId && (!current.runtime_id || current.runtime_id !== runtime || (current.model || "") !== model ? <p role="status">请先保存运行时和模型设置，再测试模型调用。</p> : <div className="team-agent-settings-actions team-agent-diagnostics"><AgentProbe agent={current} endpointHint={runtimeOf(current)?.daemon_id === daemon.data?.daemonId && endpointMismatch ? "endpointMismatch" : undefined} remote={(current.system_key === "mobilework" && runtimeOf(current)?.provider === "mc") || runtimeOf(current)?.daemon_id !== daemon.data?.daemonId} provider={runtimeOf(current)?.provider}/></div>)}
              </>}
              {tab === "access" && <>
                <h3>谁可以运行该智能体</h3>
                <div className="team-agent-settings-card team-agent-access-options" role="radiogroup" aria-label="访问范围">
                  {[["private", "仅自己", "只有你可以运行该智能体"], ["workspace", "整个工作区", "默认允许工作区内所有成员运行该智能体"], ["members", "指定成员", "只有你选择的人可以运行该智能体"]].map(([value,label,hint]) =>
                    <label key={value}><input type="radio" name="agent-access" value={value} checked={access === value} onChange={() => { setAccess(value); setValidated(false); }}/><span><strong>{label}</strong><small>{hint}</small></span></label>)}
                </div>
                {access === "members" && <div className="team-agent-settings-card team-agent-access-members" aria-label="可调用成员">
                  {people.members.data?.filter(m => m.user_id !== user.id).map(m => <label key={m.user_id}>
                    <input type="checkbox" checked={grants.includes(m.user_id)} onChange={e => setGrants(e.target.checked ? [...grants,m.user_id] : grants.filter(id => id !== m.user_id))}/>
                    <Avatar name={memberPrimary(m) || m.email}/><span>{memberPrimary(m) || m.email}<small>{memberSecondary(m) ? `${memberSecondary(m)} · ${m.email}` : m.email}</small></span>
                  </label>)}
                </div>}
              </>}
              {tab === "env" && editId && <>
                <h3>环境变量</h3><p className="team-squad-help">仅在此智能体运行时注入。变量值默认隐藏。</p>
                {!env ? <Action disabled={unlock.isPending} onClick={() => unlock.mutate(editId, {onSuccess: setEnv})}>解锁环境变量</Action> : <>
                  <div className="team-agent-env-list">{env.map(row => <div key={row.id}>
                    <Input aria-label="变量名" placeholder="变量名" value={row.name} onChange={e => { setEnv(env.map(x => x.id === row.id ? {...x,name:e.target.value} : x)); setEnvDirty(true); }}/>
                    <Input aria-label="变量值" placeholder="变量值" type="password" autoComplete="off" value={row.value} onChange={e => { setEnv(env.map(x => x.id === row.id ? {...x,value:e.target.value} : x)); setEnvDirty(true); }}/>
                    <Action onClick={() => { setEnv(env.filter(x => x.id !== row.id)); setEnvDirty(true); }}>移除</Action>
                  </div>)}</div>
                  <Action onClick={() => { setEnv([...env,{id:crypto.randomUUID(),name:"",value:""}]); setEnvDirty(true); }}><Plus size={15}/>添加变量</Action>
                </>}
                <Failure error={unlock.error}/>
              </>}
              {tab === "args" && <Field label="额外的命令行参数 · 每行一个参数"><Textarea rows={6} value={args} onChange={e => setArgs(e.target.value)}/></Field>}
              {editProblem && validated && <p role="alert" className="tm-error">{editProblem}</p>}
              <Failure error={save.error}/>
              </section>
            </div>
          )}
          <div className={mode === "agent" ? "team-agent-settings-footer team-agent-settings-actions" : "team-agent-settings-actions"}>
            {mode === "invite" && <Failure error={save.error}/>}
            <Action onClick={requestCloseSettings} disabled={save.isPending || unlock.isPending}>{mode === "agent" ? "取消更改" : "取消"}</Action>
            <Action primary disabled={save.isPending || (mode === "agent" ? loadingAvatar || unlock.isPending : !email)} onClick={() => {
              if (mode === "agent" && editProblem) { setValidated(true); if (envError && editProblem === envError) setTab("env"); else if (editProblem === "请选择至少一位成员") setTab("access"); else setTab("general"); return; }
              save.mutate();
            }}>{text("save")}</Action>
          </div>
          {discardSettings && <Modal title="放弃未保存的更改？" onClose={() => setDiscardSettings(false)}>
            <p className="team-squad-help">当前设置的修改尚未保存。</p>
            <div className="team-agent-settings-actions">
              <Action onClick={() => setDiscardSettings(false)}>继续编辑</Action>
              <Action onClick={closeSettings}>放弃更改</Action>
            </div>
          </Modal>}
        </Modal>
      )}
    </>
  );
}
