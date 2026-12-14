import { AssignedWork } from "./assigned-work";
import { SidePanel } from "./work-tools";
import { Directory } from "./directory";
import { IDSchema, request } from "../workbench/api";
import { useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ChevronLeft,
  ArrowRight,
  Plus,
  Users,
  Crown,
  Archive,
  MessageCircle,
  SlidersHorizontal,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Link2,
  Copy,
  Bot,
  Search,
  Sparkles,
} from "lucide-react";
import type { Squad, SquadMember } from "@multica/core/types";
import { ApiError } from "@multica/core/api";
import { teamApi, text, useTeam, useTeamQuery, useTeamAction } from "./client";
import { useTeamPeople } from "./tasks";
import { RoomTaskComposer } from "./room-task";
import {
  Action,
  Empty,
  Failure,
  Field,
  Input,
  Modal,
  Textarea,
} from "./ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AvatarArtwork } from "./workspace-avatar";
import { directoryAvatarImage, directoryAvatarPalette } from "./directory-avatar";

export function SquadsPage() {
  const [params, setParams] = useSearchParams();
  const selected = params.get("squad");
  const people = useTeamPeople();
  const { user, workspace } = useTeam();
  const [scope, setScope] = useState("全部小队");
  const [create, setCreate] = useState<{instructions?:string}>();
  const [assistant, setAssistant] = useState(false);
  const manage = people.role === "owner" || people.role === "admin";
  const open = (id?: string) => {
    setAssistant(false);
    setParams({ view: "squads", ...(id ? { squad: id } : {}) });
  };
  const squads = (people.squads.data || []).filter((s) => !s.archived_at);
  return (
    <>
      {selected ? (
        <SquadDetail key={selected} id={selected} onBack={() => open()} />
      ) : (
        <>
          <Failure
            error={
              people.squads.error || people.agents.error || people.members.error
            }
            retry={() => {
              void people.squads.refetch();
              void people.agents.refetch();
              void people.members.refetch();
            }}
          />
          <Directory
            kind="小队"
            loading={people.squads.isPending}
            scope={scope}
            onScope={setScope}
            onOpen={open}
            onCreate={manage ? ()=>setCreate({}) : undefined}
            onAssist={manage && workspace.kind !== "personal" ? ()=>setAssistant(true) : undefined}
            items={squads.map((s) => ({
              id: s.id,
              name: s.name,
              avatar: s.avatar_url,
              description: s.description,
              owner: people.name(s.creator_id),
              mine: s.creator_id === user.id,
              first: people.name(s.leader_id),
              second: "",
              people:s.member_preview?.map(m=>({id:m.member_type+":"+m.member_id,label:people.name(m.member_id),agent:m.member_type==="agent"})),
              members: s.member_count ?? s.member_preview?.length ?? 0,
            }))}
          />
        </>
      )}
      {!selected && assistant && manage && workspace.kind !== "personal" && <SidePanel
        ws={workspace.id} kind="squad-directory" id={workspace.id} context={{title:"智能体小队配置"}}
        close={()=>setAssistant(false)}
        configDraft={instructions=>{setAssistant(false);setCreate({instructions});}}/>}
      {create && (
        <SquadEditor
          people={people}
          initialInstructions={create.instructions}
          onClose={() => setCreate(undefined)}
          onSaved={(s) => {
            setCreate(undefined);
            open(s.id);
          }}
        />
      )}
    </>
  );
}

type People = ReturnType<typeof useTeamPeople>;
type MemberTarget = Pick<SquadMember, "member_type" | "member_id">;
const memberKey = (m: MemberTarget) => `${m.member_type}:${m.member_id}`;

function eligibleAgents(people: People) {
  const admin = people.role === "owner" || people.role === "admin";
  return (people.agents.data || []).filter((a) =>
    !a.archived_at && (!!a.runtime_id || a.system_key === "mobilework") && (admin || people.allowed(a)),
  );
}

function memberOptions(people: People) {
  return [
    ...eligibleAgents(people).map((a) => ({ member_type: "agent" as const, member_id: a.id, name: a.name, avatar: a.avatar_url })),
    ...(people.members.data || []).map((m) => ({ member_type: "member" as const, member_id: m.user_id, name: people.name(m.user_id), avatar: m.avatar_url })),
  ];
}

function MemberAvatar({ name, avatar, agent }: { name: string; avatar?: string | null; agent: boolean }) {
  return <span className="squad-choice-avatar" data-agent={agent}>
    <AvatarArtwork value={avatar} size={25} fallback={agent ? <Bot size={15}/> : [...name.trim()][0]}/>
  </span>;
}

function MemberChoices({ options, selected, onChange, search }: {
  options: ReturnType<typeof memberOptions>;
  selected: ReadonlySet<string>;
  onChange: (key: string, checked: boolean) => void;
  search?: string;
}) {
  const visible = options.filter((o) => !search || o.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <div className={`squad-member-choices${search !== undefined ? " squad-create-choices" : ""}`}>
    {visible.map((o) => {
      const key = memberKey(o);
      const agent = o.member_type === "agent";
      return <label key={key}>
        <input type="checkbox" checked={selected.has(key)} onChange={(e) => onChange(key, e.target.checked)}/>
        {search !== undefined && <MemberAvatar name={o.name} avatar={o.avatar} agent={agent}/>}
        <span>{o.name}</span><small>{agent ? "智能体" : search === undefined ? "工作区成员" : "成员"}</small>
      </label>;
    })}
    {!visible.length && <p className="team-squad-help">{options.length ? "没有匹配的智能体或成员。" : "没有其他可选成员。"}</p>}
  </div>;
}

function SquadForm({ title, submit, pending, disabled, close, onSubmit, children, wide }: {
  title: string;
  submit: string;
  pending: boolean;
  disabled?: boolean;
  close: () => void;
  onSubmit: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const trigger = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  return <Modal title={title} className={`squad-form-dialog${wide ? " squad-form-wide" : ""}`}
    onClose={() => { if (!pending) close(); }} finalFocus={() => trigger.current}>
    <form onSubmit={(e) => { e.preventDefault(); if (!pending && !disabled) onSubmit(); }}>
      <div className="squad-form-body"><fieldset disabled={pending}>{children}</fieldset></div>
      <div className="team-modal-actions">
        <Action type="button" onClick={close} disabled={pending}>取消</Action>
        <Action type="submit" primary disabled={pending || disabled}>{pending ? "保存中…" : submit}</Action>
      </div>
    </form>
  </Modal>;
}

function toggleChoice(previous: ReadonlySet<string>, key: string, checked: boolean) {
  const next = new Set(previous);
  if (checked) next.add(key); else next.delete(key);
  return next;
}

function SquadEditor({ squad, members = [], people, initialInstructions, onClose, onSaved }: {
  squad?: Squad;
  members?: SquadMember[];
  people: People;
  initialInstructions?: string;
  onClose: () => void;
  onSaved: (s: Squad) => void;
}) {
  const [name, setName] = useState(squad?.name || "");
  const [description, setDescription] = useState(squad?.description || "");
  const [instructions, setInstructions] = useState(initialInstructions ?? "");
  const [leader, setLeader] = useState(squad?.leader_id || "");
  const [color, setColor] = useState<number | undefined>(squad?.avatar_url ? undefined : 0);
  const [search, setSearch] = useState("");
  const [initial] = useState(() => new Set(members.map(memberKey)));
  const [selected, setSelected] = useState(initial);
  const [persisted, setPersisted] = useState<Squad>();
  const leaders = eligibleAgents(people);
  const options = memberOptions(people).filter((o) => memberKey(o) !== `agent:${leader}`);
  const save = useTeamAction(async () => {
    const fields = {
      name: name.trim(), description: description.trim(), leader_id: leader,
      ...(color === undefined ? {} : { avatar_url: directoryAvatarImage(color, "squad") }),
    };
    let result = persisted;
    if (!result || squad) {
      result = squad
        ? await teamApi.updateSquad(squad.id, { ...fields, leader_id: leader === squad.leader_id ? undefined : leader })
        : await teamApi.createSquad({...fields,...(instructions.trim() ? {instructions:instructions.trim()} : {})});
      setPersisted(result);
    }
    if (options.some((o) => initial.has(memberKey(o)) !== selected.has(memberKey(o)))) {
      // API membership operations are separate. Re-read before a retry so a
      // partially successful save never creates another squad or adds a member twice.
      const current = new Set((await teamApi.listSquadMembers(result.id)).map(memberKey));
      for (const o of options) {
        const key = memberKey(o);
        const target = { member_type: o.member_type, member_id: o.member_id };
        if (selected.has(key) && !initial.has(key) && !current.has(key)) await teamApi.addSquadMember(result.id, target);
        if (!selected.has(key) && initial.has(key) && current.has(key)) await teamApi.removeSquadMember(result.id, target);
      }
    }
    return result;
  });
  const created = !squad && persisted;
  return <SquadForm wide title={squad ? "编辑小队" : "创建小队"} submit={squad ? "保存修改" : created ? "重试保存成员" : "创建小队"}
    pending={save.isPending} disabled={!name.trim() || !leader} close={() => created ? onSaved(created) : onClose()}
    onSubmit={() => save.mutate(undefined, { onSuccess: onSaved })}>
    <fieldset disabled={!!created}>
      <div className="mw-agent-colors" role="group" aria-label="小队头像">
        {directoryAvatarPalette.map(([label, background, foreground], i) => <button key={label} type="button" aria-label={`选择${label}头像`} aria-pressed={color === i} onClick={() => setColor(i)}>
          <span style={{ background, color: foreground }}><Users size={20}/></span>
        </button>)}
      </div>
      <Field label="小队名称"><Input aria-label="小队名称" autoFocus required maxLength={50} value={name} onChange={(e) => setName(e.target.value)} placeholder="为协作者取一个名字"/></Field>
      <Field label="描述"><Textarea rows={3} maxLength={255} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="描述职责与工作目标"/></Field>
      <div className="mw-agent-description-count">{description.length} / 255</div>
      {initialInstructions !== undefined && <Field label="指令"><Textarea rows={6} value={instructions}
        onChange={event=>setInstructions(event.target.value)}/></Field>}
      <Field label="队长智能体"><select aria-label="队长智能体" value={leader} required onChange={(e) => setLeader(e.target.value)}>
        <option value="">选择队长</option>
        {squad && !leaders.some((a) => a.id === squad.leader_id) && <option value={squad.leader_id}>{people.name(squad.leader_id)}</option>}
        {leaders.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></Field>
      {!leaders.length && !leader && <p className="team-squad-help">请先创建一个可用的智能体作为队长。</p>}
    </fieldset>
    <div className="squad-members-title">成员 <small>（可选）</small></div>
    <label className="squad-member-search"><Search size={15}/><input aria-label="搜索智能体或成员" placeholder="搜索智能体或成员" value={search} onChange={(e) => setSearch(e.target.value)}/></label>
    <div className="squad-selected-members" aria-live="polite">{options.filter((o) => selected.has(memberKey(o))).map((o) => o.name).join("、")}</div>
    <MemberChoices options={options} selected={selected} search={search} onChange={(key, checked) => setSelected((prev) => toggleChoice(prev, key, checked))}/>
    <Field label="访问权限"><output>整个工作区</output></Field>
    {save.error && persisted && <p className="team-squad-help" role="status">小队信息已保存，部分成员更改未能完成。可以重试。</p>}
    <Failure error={save.error}/>
  </SquadForm>;
}

function SquadDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { user, workspace } = useTeam();
  const people = useTeamPeople();
  const squad = useTeamQuery(["squad", id], () => teamApi.getSquad(id));
  const members = useTeamQuery(["squadMembers", id], () =>
    teamApi.listSquadMembers(id),
  );
  const status = useTeamQuery(["squadStatus", id], () =>
    teamApi.getSquadMemberStatus(id),
  );
  const [, routeTo] = useSearchParams();
  const openRoom = useTeamAction(async () => {
    const room = await request(workspace.id, "/squad-room/" + id, IDSchema, {});
    routeTo({ view: "rooms", room: room.id });
  });
  const [edit, setEdit] = useState<false | true | "avatar" | "name" | "description">(false);
  const [hideProperties, setHideProperties] = useState(false);
  const clipboard = useTeamAction((value: string) => navigator.clipboard.writeText(value));
  const leaderUpdate = useTeamAction((leader_id: string) => teamApi.updateSquad(id, { leader_id }));
  const [editInstructions, setEditInstructions] = useState<{draft?:string}>();
  const [assistant, setAssistant] = useState(false);
  const [archive, setArchive] = useState(false);
  const [memberEditor, setMemberEditor] = useState<SquadMember | "new" | null>(
    null,
  );
  const [remove, setRemove] = useState<SquadMember | null>(null);
  const action = useTeamAction(async (mode: "archive" | "remove") => {
    if (mode === "archive") {
      await teamApi.deleteSquad(id);
      onBack();
    } else if (remove) {
      await teamApi.removeSquadMember(id, remove);
      setRemove(null);
    }
  });
  const s = squad.data;
  const canManage =
    !!s &&
    !s.archived_at &&
    (people.role === "owner" || people.role === "admin");
  const [assign, setAssign] = useState(false);
  const assignWork = () => setAssign(true);
  const memberRoster = members.data ?? [];
  const leaders = eligibleAgents(people);
  const memberInfo = (m: MemberTarget) => {
    const person = m.member_type === "agent" ? people.agents.data?.find((a) => a.id === m.member_id)
      : people.members.data?.find((u) => u.user_id === m.member_id);
    return { name: people.name(m.member_id) || person?.name || "", avatar: person?.avatar_url };
  };
  const date = (value: string) => value ? new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value)) : "—";
  return (
    <div className="team-squad-detail">
      <div className="team-squad-toolbar">
        <div className="team-squad-breadcrumb">
          <button type="button" onClick={onBack}><ChevronLeft size={15}/>小队</button>
          {s && <><span>/</span><strong>{s.name}</strong></>}
        </div>
        {s && <div className="team-actions">
          {!s.archived_at && <Action size="sm" aria-label="用小队开聊" disabled={openRoom.isPending} onClick={() => openRoom.mutate()}><MessageCircle size={15}/>对话</Action>}
          {canManage && workspace.kind !== "personal" && <Action size="sm" onClick={()=>setAssistant(true)}><Sparkles size={15}/>AI 辅助完善配置</Action>}
          {canManage && <Action size="sm" aria-label="编辑小队" title="编辑小队" disabled={!members.data} onClick={() => setEdit(true)}><SlidersHorizontal size={15}/>编辑小队</Action>}
          {!s.archived_at && <Action size="sm" primary onClick={assignWork}><Plus size={16}/>分配工作</Action>}
          <DropdownMenu>
            <DropdownMenuTrigger render={<button type="button" className="team-squad-icon" aria-label="更多操作"/>}><MoreHorizontal size={17}/></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => clipboard.mutate(location.href)}><Link2 size={15}/>复制链接</DropdownMenuItem>
              <DropdownMenuItem onClick={() => clipboard.mutate(s.id)}><Copy size={15}/>复制 ID</DropdownMenuItem>
              {canManage && <DropdownMenuItem onClick={() => {
                action.reset();
                setArchive(true);
              }}><Archive size={15}/>归档小队</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
          <button type="button" className="team-squad-icon" aria-label={hideProperties ? "显示属性" : "收起属性"} aria-pressed={!hideProperties} onClick={() => setHideProperties((v) => !v)}><PanelRight size={16}/></button>
        </div>}
      </div>
      <Failure error={squad.error || members.error || status.error || people.agents.error || people.members.error}
        retry={() => { void squad.refetch(); void members.refetch(); void status.refetch(); void people.agents.refetch(); void people.members.refetch(); }}/>
      <Failure error={openRoom.error || clipboard.error}/>
      {clipboard.isSuccess && <span className="sr-only" role="status">已复制</span>}
      {!s ? squad.isPending && <Empty>{text("loading")}</Empty> : <>
        <div className="team-squad-detail-grid" data-properties={!hideProperties}>
          <div className="team-squad-main">
            <div className="team-squad-heading">
              {canManage ? <button type="button" className="team-workspace-icon" aria-label="更换头像" onClick={() => setEdit("avatar")}>
                <AvatarArtwork value={s.avatar_url} size={48} fallback={<Users size={23} strokeWidth={1.7}/>}/>
              </button> : <span className="team-workspace-icon"><AvatarArtwork value={s.avatar_url} size={48} fallback={<Users size={23} strokeWidth={1.7}/>}/></span>}
              <div>
                <h1>{canManage ? <button type="button" title="编辑名称" onClick={() => setEdit("name")}>{s.name}</button> : s.name}</h1>
                {canManage ? <button type="button" className="team-squad-description" title="编辑描述" onClick={() => setEdit("description")}>{s.description || "添加描述…"}</button>
                  : <p className="team-squad-description">{s.description || text("squadNoDescription")}</p>}
              </div>
            </div>
            {s.archived_at && <div className="team-notice">{text("squadArchived")}</div>}
            <section className="team-squad-section">
              <div className="team-squad-section-title">
                <h2>成员 <small>{members.data?.length ?? "—"}</small></h2>
                {canManage && <Action size="sm" disabled={!members.data} onClick={() => setMemberEditor("new")}><Plus size={15}/>添加成员</Action>}
              </div>
              {members.isPending && <Empty>{text("loading")}</Empty>}
              {!!memberRoster.length && <div className="team-squad-member-list">{memberRoster.map((m) => {
                const agent = m.member_type === "agent";
                const leader = agent && m.member_id === s.leader_id;
                const state = status.data?.members.find((x) => memberKey(x) === memberKey(m))?.status;
                const person = memberInfo(m);
                const locateMember = () => routeTo(agent ? { view: "agents", agent: m.member_id } : { view: "settings", members: "1" });
                const role = m.role && m.role !== "leader" ? m.role : "";
                return <article className="team-squad-member" key={m.id}>
                  <button type="button" className="team-squad-member-avatar" aria-label={`查看${person.name}`} onClick={locateMember}><MemberAvatar {...person} agent={agent}/></button>
                  <div className="team-squad-member-copy">
                    <span>{agent ? <button type="button" onClick={locateMember}>{person.name}</button> : person.name}
                      {leader && <small className="team-squad-leader"><Crown size={11}/>队长</small>}
                      <small>{agent ? "智能体" : "成员"}</small>
                    </span>
                    {canManage ? <button type="button" className="team-squad-role" aria-label="角色说明" title={role || "添加角色"} onClick={() => setMemberEditor(m)}>{role ? <><span aria-hidden="true">· </span><span>{role}</span></> : "添加角色…"}</button>
                       : role && <small className="team-squad-role">· {role}</small>}
                  </div>
                  {agent && state && <span className="team-squad-state"><i data-state={state}/>{text(`squadState.${state}`)}</span>}
                  {canManage && <DropdownMenu>
                    <DropdownMenuTrigger render={<button type="button" className="team-squad-icon" aria-label={`${person.name} 的操作`}/>}><MoreHorizontal size={16}/></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => setMemberEditor(m)}>编辑角色分工</DropdownMenuItem>
                      {!leader && <DropdownMenuItem onClick={() => { action.reset(); setRemove(m); }}>移除成员</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>}
                </article>;
              })}</div>}
            </section>
            <section className="team-squad-section">
              <div className="team-squad-section-title"><h2>指引</h2>
                {canManage && <Action size="sm" aria-label="编辑小队指引" onClick={() => setEditInstructions({})}><Pencil size={15}/>编辑</Action>}
              </div>
              <p className="team-squad-guide">{s.instructions || text("squadInstructionsHint")}</p>
            </section>
            <AssignedWork key={s.id} id={s.id} recent onAssign={s.archived_at ? undefined : assignWork}/>
          </div>
          {!hideProperties && <aside className="team-squad-properties" aria-label="小队属性">
            <h2>属性</h2>
            <dl>
              <dt>队长</dt><dd>{canManage ? <select aria-label="更换队长" value={s.leader_id} disabled={leaderUpdate.isPending || !leaders.length}
                onChange={(e) => leaderUpdate.mutate(e.target.value)}>
                {!leaders.some((a) => a.id === s.leader_id) && <option value={s.leader_id}>{people.name(s.leader_id)}</option>}
                {leaders.map((a) => <option value={a.id} key={a.id}>{a.name}</option>)}
              </select> : people.name(s.leader_id)}</dd>
              <dt>成员</dt><dd><span className="team-squad-preview">{memberRoster.slice(0,4).map((m) => <MemberAvatar key={m.id} {...memberInfo(m)} agent={m.member_type === "agent"}/>)}</span>{members.data?.length ?? "—"} 位成员</dd>
              <dt>可见范围</dt><dd>整个工作区</dd>
              <dt>创建者</dt><dd>{s.creator_id === user.id ? "我" : people.name(s.creator_id)}</dd>
              <dt>创建时间</dt><dd>{date(s.created_at)}</dd>
              <dt>更新时间</dt><dd>{date(s.updated_at)}</dd>
            </dl>
            <Failure error={leaderUpdate.error}/>
          </aside>}
        </div>
          {assign && <RoomTaskComposer initialOwner={"squad:" + id} onClose={() => setAssign(false)} onCreated={(_id, keepOpen) => { if (!keepOpen) setAssign(false); }}/>}
          {edit === true && <SquadEditor squad={s} members={members.data} people={people} onClose={() => setEdit(false)} onSaved={() => setEdit(false)}/>}
        {typeof edit === "string" && <SquadIdentityEditor squad={s} field={edit} onClose={() => setEdit(false)}/>}
          {canManage && assistant && workspace.kind !== "personal" && <SidePanel
            ws={workspace.id} kind="squad-config" id={s.id} context={{title:s.name}}
            close={()=>setAssistant(false)}
            configDraft={draft=>{setAssistant(false);setEditInstructions({draft});}}/>}
          {editInstructions && <SquadInstructions squad={s} draft={editInstructions.draft} onClose={() => setEditInstructions(undefined)}/>}
          {memberEditor === "new" && <AddMembers squad={s} members={members.data || []} people={people} onClose={() => setMemberEditor(null)}/>}
          {memberEditor && memberEditor !== "new" && <MemberRoleEditor squad={s} member={memberEditor} onClose={() => setMemberEditor(null)}/>}
          {(archive || remove) && (
            <Modal
              className={archive ? "directory-archive-dialog" : undefined}
              title={text(archive ? "archiveSquad" : "removeSquadMember")}
              onClose={() => {
                if (!action.isPending) {
                  setArchive(false);
                  setRemove(null);
                }
              }}
            >
              <div className={archive ? "directory-archive-body" : undefined}>
                {archive ? <>
                  <p>{text("confirmArchiveName").replace("{name}", s.name)}</p>
                  <p className="directory-archive-help">{text("archiveSquadHint")}</p>
                </> : <p>{text("removeSquadMemberHint")} {remove ? people.name(remove.member_id) : ""}</p>}
                <Failure error={action.error} message={
                  archive && action.error instanceof ApiError && action.error.status === 409
                    ? action.error.message
                    : undefined
                } />
              </div>
              <div className={archive ? "directory-archive-footer" : "team-modal-actions"}>
                <Action
                  disabled={action.isPending}
                  onClick={() => {
                    setArchive(false);
                    setRemove(null);
                  }}
                >
                  {text("cancel")}
                </Action>
                <Action
                  primary
                  disabled={action.isPending}
                  onClick={() => action.mutate(archive ? "archive" : "remove")}
                >
                  {text(archive ? "confirmArchiveAgent" : "remove")}
                </Action>
              </div>
            </Modal>
          )}
      </>}
    </div>
  );
}

function SquadIdentityEditor({ squad, field, onClose }: { squad: Squad; field: "avatar" | "name" | "description"; onClose: () => void }) {
  const [value, setValue] = useState(field === "name" ? squad.name : squad.description);
  const [color, setColor] = useState<number | undefined>();
  const save = useTeamAction(() => teamApi.updateSquad(squad.id,
    field === "avatar" ? (color === undefined ? {} : { avatar_url: directoryAvatarImage(color, "squad") })
      : field === "name" ? { name: value.trim() } : { description: value.trim() }));
  return <SquadForm title={field === "avatar" ? "更换头像" : field === "name" ? "编辑名称" : "编辑描述"} submit="保存"
    pending={save.isPending} disabled={field === "name" ? !value.trim() : field === "avatar" && color === undefined}
    close={onClose} onSubmit={() => save.mutate(undefined, { onSuccess: onClose })}>
    {field === "avatar" ? <div className="mw-agent-colors" role="group" aria-label="小队头像">
      {directoryAvatarPalette.map(([label, background, foreground], i) => <button key={label} type="button" aria-label={`选择${label}头像`} aria-pressed={color === i} onClick={() => setColor(i)}><span style={{ background, color: foreground }}><Users size={20}/></span></button>)}
    </div> : field === "name" ? <Field label="小队名称"><Input required maxLength={50} value={value} onChange={(e) => setValue(e.target.value)}/></Field>
      : <Field label="描述"><Textarea rows={3} maxLength={255} value={value} onChange={(e) => setValue(e.target.value)}/></Field>}
    <Failure error={save.error}/>
  </SquadForm>;
}

function AddMembers({ squad, members, people, onClose }: {
  squad: Squad;
  members: SquadMember[];
  people: People;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const options = memberOptions(people).filter((o) => !members.some((m) => memberKey(o) === memberKey(m)));
  const chosen = options.filter((o) => selected.has(memberKey(o)));
  const add = useTeamAction(async () => {
    const current = new Set((await teamApi.listSquadMembers(squad.id)).map(memberKey));
    for (const o of chosen) {
      if (!current.has(memberKey(o))) await teamApi.addSquadMember(squad.id, { member_type: o.member_type, member_id: o.member_id });
    }
  });
  return <SquadForm title="添加小队成员" submit="添加所选成员" pending={add.isPending} disabled={!chosen.length} close={onClose}
    onSubmit={() => add.mutate(undefined, { onSuccess: onClose })}>
    <MemberChoices options={options} selected={selected} onChange={(key, checked) => setSelected((prev) => toggleChoice(prev, key, checked))}/>
    <Failure error={add.error}/>
  </SquadForm>;
}

function MemberRoleEditor({ squad, member, onClose }: { squad: Squad; member: SquadMember; onClose: () => void }) {
  const [role, setRole] = useState(member.role === "leader" ? "" : member.role || "");
  const save = useTeamAction(() => teamApi.updateSquadMemberRole(squad.id, {
    member_type: member.member_type, member_id: member.member_id, role: role.trim(),
  }));
  return <SquadForm title="编辑角色分工" submit="保存" pending={save.isPending} close={onClose}
    onSubmit={() => save.mutate(undefined, { onSuccess: onClose })}>
    <Field label="角色说明"><Textarea rows={4} maxLength={250} autoFocus value={role} onChange={(e) => setRole(e.target.value)} placeholder="告诉队长，这位成员适合处理什么工作"/></Field>
    <Failure error={save.error}/>
  </SquadForm>;
}

function SquadInstructions({ squad, draft, onClose }: { squad: Squad; draft?:string; onClose: () => void }) {
  const [instructions, setInstructions] = useState(draft ?? squad.instructions ?? "");
  const save = useTeamAction(() => teamApi.updateSquad(squad.id, { instructions }));
  return <SquadForm title="编辑小队指引" submit="保存指令" pending={save.isPending} close={onClose}
    onSubmit={() => save.mutate(undefined, { onSuccess: onClose })}>
    <Field label="指令"><Textarea rows={10} autoFocus value={instructions} onChange={(e) => setInstructions(e.target.value)}/></Field>
    <Failure error={save.error}/>
  </SquadForm>;
}
