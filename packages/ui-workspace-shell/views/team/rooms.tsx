import {privateMention,privateWorkMention} from "./private-mention";
import {mentionsWork,mentionTargets,mentionRoute} from "../workbench/mention-targets";
import {InviteCard} from "./invite-card";
import {ConversationManagement,ConversationInformation,ConversationProject} from "./conversation-people";
import { TeamMarkdown } from "./markdown";
import {
  CollapsibleAnswer,
  ComposerCharHint,
  composerOverLimit,
  useComposerMaxChars,
} from "./collapsible-answer";
import { ConversationComposer, ConversationTools, ConversationSendGlyph } from "./conversation-composer";
import {Download, MessageCircle, MessageSquare, Network, ListTodo, Users as MemberIcon, ZoomIn, ZoomOut} from "lucide-react";
import workAvatar from "../../../../desktop/renderer/assets/ai-message-avatar.svg?inline";
import { ArrowLeft, ArrowUpRight, AtSign, Bot, ChevronRight, Copy, CornerDownRight, FileText, Folder, Link2, Pencil, Plus, Search, Settings, Users, X } from "../icons";
import {RoomTaskComposer} from "./room-task";
import {RoomSearch} from "./room-search";
import {ConversationHeader} from "./conversation-header";
import { useWorkPatrolScope, WorkHelpFinding, WorkSyncFinding } from "./work-patrol";
import {prepareMentionAgents} from "./mention-runtime";
import {executionErrorMessage} from "./execution-error";
import {useRoomRead} from "./room-read";
import {MessageReceipts} from "./room-receipts";
import {isEmojiStickerMessage} from "./emoji-picker";
import {locate, messageExcerpt} from "./relations";
import {readAttachment} from "../workbench/composer-files";
import { SidePanel } from "./work-tools";
import { SIDECHAT_FILL_COMPOSER } from "./sidechat-actions";
import { Component, Fragment, useEffect, useRef, useState, type ErrorInfo, type KeyboardEvent as ReactKeyEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { IDSchema, request, WorkbenchAccessError } from "../workbench/api";
import {
  teamApi,
  teamServer,
  useTeam,
  useTeamAction,
  useTeamQuery,
} from "./client";
import { memberOptionLabel, memberPrimary, memberSecondary } from "./member-display";
import { teamFetch } from "./request-transport";
import {
  Action,
  Empty,
  Failure,
  Field,
  Input,
  Modal,
  Picker,
  Textarea,
} from "./ui";
import { rememberTeamRoute } from "../workbench/team-route";

const ROOM_HISTORY_PAGE = 80;

/** Isolate one bad bubble so a single message cannot unmount the whole room. */
class MessageBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {}
  render() {
    if (this.state.failed) {
      return (
        this.props.fallback ?? (
          <p className="room-system-message" role="alert">
            这条消息无法展示，已跳过。
          </p>
        )
      );
    }
    return this.props.children;
  }
}

class RoomBoundary extends Component<
  { children: ReactNode; onBack: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {}
  render() {
    if (this.state.error) {
      return (
        <section className="v3-room-unavailable" aria-label="会话详情">
          <div role="alert">
            <h3>这个会话暂时打不开</h3>
            <p>多半是某条历史消息渲染失败。可先返回列表，或重试打开。</p>
          </div>
          <Failure error={this.state.error} retry={() => this.setState({ error: null })} />
          <Action onClick={this.props.onBack}>
            <ArrowLeft size={14} />
            返回会话
          </Action>
        </section>
      );
    }
    return this.props.children;
  }
}

type RoomStickyAgent = {id: string; name: string; builtin: boolean; label?: string; nickname?: string; online?: boolean; host_id?: string};

/** Mirror room_names_agent: @name after start/whitespace, then end/space/punct. */
function contentNamesAgent(body: string, name: string) {
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\s\\u3000])@${escaped}(?=$|[\\s\\u3000\\p{P}])`, "u").test(body);
}

/** Server requires @agentName when agent_id is set; sticky/reply paths send plain text. */
function withAgentMention(body: string, agent: {builtin: boolean; name: string}) {
  const token = agent.builtin ? "Work" : agent.name;
  if (!token || contentNamesAgent(body, token)) return body;
  const trimmed = body.trim();
  return trimmed ? `@${token} ${trimmed}` : `@${token}`;
}

function avatarTone(name:string) {
  return Array.from(name).reduce((sum,char)=>sum+char.charCodeAt(0),0)%4;
}

function isImageName(name:string){
  return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
}

function RoomImageViewer({url,name,onClose}:{url:string;name:string;onClose:()=>void}){
  const [scale,setScale]=useState(1);
  const [offset,setOffset]=useState({x:0,y:0});
  const drag=useRef<{x:number;y:number;ox:number;oy:number}|null>(null);
  const clamp=(value:number)=>Math.min(5,Math.max(0.5,value));
  const zoomBy=(delta:number)=>setScale(current=>{
    const next=clamp(Number((current+delta).toFixed(2)));
    if(next<=1) setOffset({x:0,y:0});
    return next;
  });
  useEffect(()=>{
    const previous=document.body.style.overflow;
    document.body.style.overflow="hidden";
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==="Escape") onClose();
      if(e.key==="+"||e.key==="=") setScale(current=>Math.min(5,Number((current+0.2).toFixed(2))));
      if(e.key==="-"||e.key==="_") setScale(current=>{
        const next=Math.max(0.5,Number((current-0.2).toFixed(2)));
        if(next<=1) setOffset({x:0,y:0});
        return next;
      });
      if(e.key==="0"){setScale(1);setOffset({x:0,y:0});}
    };
    window.addEventListener("keydown",onKey);
    return ()=>{document.body.style.overflow=previous;window.removeEventListener("keydown",onKey);};
  },[onClose]);
  const onWheel=(e:ReactWheelEvent)=>{
    e.preventDefault();
    zoomBy(e.deltaY<0?0.15:-0.15);
  };
  const onPointerDown=(e:ReactPointerEvent<HTMLDivElement>)=>{
    if(scale<=1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={x:e.clientX,y:e.clientY,ox:offset.x,oy:offset.y};
  };
  const onPointerMove=(e:ReactPointerEvent<HTMLDivElement>)=>{
    if(!drag.current) return;
    setOffset({
      x:drag.current.ox+(e.clientX-drag.current.x),
      y:drag.current.oy+(e.clientY-drag.current.y),
    });
  };
  const endDrag=()=>{drag.current=null;};
  return createPortal(
    <div className="room-image-viewer" role="dialog" aria-modal="true" aria-label={"预览 "+name} onClick={onClose} onWheel={onWheel}>
      <header className="room-image-viewer-bar" onClick={e=>e.stopPropagation()}>
        <strong title={name}>{name}</strong>
        <div className="room-image-viewer-actions">
          <button type="button" aria-label="缩小" onClick={()=>zoomBy(-0.2)}><ZoomOut size={18}/></button>
          <button type="button" aria-label="放大" onClick={()=>zoomBy(0.2)}><ZoomIn size={18}/></button>
          <a href={url} download={name} aria-label="下载原图"><Download size={18}/></a>
          <button type="button" aria-label="关闭" onClick={onClose}><X size={18}/></button>
        </div>
      </header>
      <div
        className="room-image-viewer-stage"
        data-zoomed={scale>1?"":undefined}
        onClick={e=>e.stopPropagation()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <img
          src={url}
          alt={name}
          draggable={false}
          style={{transform:`translate(${offset.x}px, ${offset.y}px) scale(${scale})`}}
          onDoubleClick={()=>{
            if(scale>1){setScale(1);setOffset({x:0,y:0});}
            else setScale(2);
          }}
        />
      </div>
      <p className="room-image-viewer-hint">滚轮缩放 · 双击放大/还原 · Esc 关闭</p>
    </div>,
    document.body,
  );
}

function RoomImage({id,name,workspace}:{id:string;name:string;workspace:string}){
  const [url,setUrl]=useState("");
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    let alive=true,object="";
    void teamFetch(teamServer+"/api/workbench/room-files/"+id,{headers:{"X-Workspace-ID":workspace}})
      .then(async r=>{if(!r.ok)throw Error();return r.blob()})
      .then(blob=>{if(!alive)return;object=URL.createObjectURL(blob);setUrl(object)})
      .catch(()=>{});
    return ()=>{alive=false;if(object)URL.revokeObjectURL(object)};
  },[id,workspace]);
  if(!url)return <button type="button" className="room-file" aria-label={name} disabled><i><FileText size={20}/></i><span><strong>{name}</strong><small>图片加载中…</small></span></button>;
  return <>
    <button type="button" className="room-image" aria-label={"预览 "+name} onClick={()=>setOpen(true)}>
      <img src={url} alt={name}/>
    </button>
    {open && <RoomImageViewer url={url} name={name} onClose={()=>setOpen(false)}/>}
  </>;
}

async function copyText(value:string){
  await navigator.clipboard.writeText(value);
}

const conversationTaskPrompt="@团队助手 请分析当前会话记录，提炼可执行事项，创建任务并关联到本会话。";
const taskStatus:Record<string,string>={backlog:"待规划",todo:"待办",in_progress:"进行中",in_review:"待验收",done:"已完成",blocked:"已阻塞",cancelled:"已取消",canceled:"已取消"};
const proposalPrefix="room-task-proposal:";
const proposalSchema=z.object({title:z.string().min(1).max(400),description:z.string().min(1).max(36000)});
function roomTaskProposal(content:string,answer:string|undefined){
  if(content.trim().split("\n",1)[0].trim().replace(/^@work /i,"@团队助手 ").toLowerCase()!==conversationTaskPrompt.toLowerCase() || !answer?.startsWith(proposalPrefix))return;
  try {return proposalSchema.safeParse(JSON.parse(answer.slice(proposalPrefix.length))).data;}catch{return;}
}

const Room = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string(),
  project_id: z.string().nullable(),
});
const agentReply = z
        .object({
          consultation:z.array(z.object({name:z.string(),status:z.string()})).default([]),
          id: z.string().optional(),
          name: z.string().default("智能体"),
          status: z.string().default(""),
          error: z.string().default(""),
          answer: z.string().default(""),
        });
const Detail = Room.extend({
  removable:z.array(z.string()).default([]),can_manage:z.boolean().default(false),
  revision: z.number(),
  owner_id: z.string(),
  project_title: z.string().nullable(),
  linked_tasks: z.array(z.object({id:z.string(),title:z.string(),identifier:z.string().optional(),status:z.string().optional(),owner:z.string().nullish(),executor:z.string().nullish(),manual:z.boolean().optional()})),
  members: z.array(z.string()),
  work_hosts: z.array(z.object({user_id:z.string(),name:z.string(),online:z.boolean().optional()})).optional(),
  member_presence: z.record(z.string(), z.object({real_name:z.string().optional(),online:z.boolean().optional()})).optional(),
  agent_nicknames: z.record(z.string(), z.string()).optional(),
  messages: z.array(
    z.object({
      agent: agentReply.nullish(),
      agent_replies:z.array(agentReply).optional(),
      work: z
        .object({
          status: z.string().default(""),
          answer: z.string().default(""),
          failure: z.string().default(""),
        })
        .nullable()
        .optional(),
      id: z.string(),
      sender_id: z.string(),
      content: z.string(),
      hidden: z.boolean().optional(),
      created_at: z.string(),
      filename: z.string(),
      upgraded:z.boolean().optional(),
      invited: z.array(z.string()).optional(),
      reply_to: z.object({id:z.string(),sender_id:z.string(),content:z.string(),name:z.string().nullish()}).nullable().optional(),
      files:z.array(z.object({id:z.string(),filename:z.string()})),
      tasks: z.array(z.string()),
      read_count: z.number().optional(),
      recipient_count: z.number().optional(),
    }),
  ),
});
const issueConversation = z.object({
  id:z.string(), title:z.string(), message_id:z.string(), kind:z.string().optional(),
  origin:z.boolean().optional(), preview:z.string().optional(),
});
export function useIssueSource(id:string, enabled:boolean) {
  const { workspace, user } = useTeam();
  const query = useQuery({
    queryKey:["team",workspace.id,"source",user.id,id],
    queryFn:()=>request(workspace.id, "/issue-source/"+id+"?include=conversations", z.object({conversations:z.array(issueConversation),background_summary:z.string().optional()})),
    enabled, staleTime:0, refetchOnMount:"always", refetchOnWindowFocus:"always", refetchInterval:2500,
  });
  const result = enabled && query.isFetchedAfterMount && !query.isError ? query.data : undefined;
  return { conversations: result?.conversations, backgroundSummary: result?.background_summary, error: query.error };
}
export function IssueSource({ data, mode = "inspector" }: { data: ReturnType<typeof useIssueSource>; mode?:"inspector" | "list" | "activity" | "summary" }) {
  const { workspace } = useTeam();
  const navigate = useNavigate();
  const {conversations,error} = data;
  const open = (source:z.infer<typeof issueConversation>) => {
    const params=new URLSearchParams(source.kind==="work" ? {view:"workbench",conversation:source.id} : source.kind==="agent-chat" ? {view:"agent-chat",chat:source.id} : {view:"rooms",room:source.id});
    if (source.message_id) params.set("message",source.message_id);
    navigate(`/team/${workspace.slug}?${params}`);
  };
  if (mode === "summary") {
    const origin = conversations?.find(conversation => conversation.origin);
    return origin ? <button type="button" onClick={() => open(origin)} title={origin.title}>
      <MessageCircle size={13}/><span>来源：{origin.title}</span><ChevronRight size={12}/>
    </button> : null;
  }
  return <section className={mode === "inspector" ? "v3-issue-source" : "v3-task-conversation-list"} data-mode={mode} aria-label={mode === "inspector" ? "任务来源" : "关联会话列表"}>
    {mode === "inspector" && <h3>任务来源</h3>}
    <Failure error={error}/>
    {conversations?.map(source=>{
      const preview = source.preview ? messageExcerpt(source.preview) : "";
      return <button type="button" key={`${source.kind}:${source.id}`} className="v3-open-source" aria-label={source.title} onClick={()=>open(source)}>
        <MessageCircle size={15}/>{mode === "activity" && <small>关联会话</small>}
        <span><strong>{source.title}</strong>{mode !== "activity" && (preview || source.origin) && <small>{mode === "inspector" && source.origin ? "打开创建此任务的会话" : preview || "创建此任务的会话"}</small>}</span><ChevronRight size={13}/>
      </button>;
    })}
    {conversations?.length === 0 && <p>没有来源会话</p>}
  </section>;
}

const roomIssueLinkResult=z.object({ok:z.literal(true)});
function RoomIssuePicker({room, linked, onClose}: {room:string; linked:string[]; onClose:()=>void}) {
  const {workspace}=useTeam();
  const [term,setTerm]=useState("");
  const [page,setPage]=useState(0);
  const size=20;
  const tasks=useTeamQuery(["room-issue-picker",term.trim(),page],()=>teamApi.listIssues({workspace_id:workspace.id,q:term.trim(),limit:size,offset:page*size}));
  const attach=useTeamAction((id:string)=>request(workspace.id,`/rooms/${room}/tasks/${id}`,roomIssueLinkResult,undefined,"PUT"));
  return <Modal title="关联已有任务" className="directory-all-work" onClose={onClose}>
    <div className="directory-all-work-body">
      <label className="directory-search"><Search size={15}/><input aria-label="搜索任务" placeholder="搜索任务名称或编号" value={term} maxLength={200} onChange={event=>{setTerm(event.target.value);setPage(0);}}/></label>
      <Failure error={tasks.error || attach.error}/>
      {tasks.isPending && <p role="status">正在查找任务…</p>}
      {tasks.data?.issues.length === 0 && <p>没有找到任务</p>}
      {tasks.data?.issues.map(issue=><button type="button" className="team-squad-work-row" key={issue.id} disabled={attach.isPending || linked.includes(issue.id)}
        onClick={()=>attach.mutate(issue.id,{onSuccess:onClose})}>
        <span><small>{issue.identifier}</small>{issue.title}</span><small>{linked.includes(issue.id) ? "已关联" : "关联"}</small>
      </button>)}
      {!!tasks.data && tasks.data.total>size && <div className="team-actions">
        <Action disabled={!page} onClick={()=>setPage(page-1)}>上一页</Action>
        <span>{page+1} / {Math.ceil(tasks.data.total/size)}</span>
        <Action disabled={(page+1)*size>=tasks.data.total} onClick={()=>setPage(page+1)}>下一页</Action>
      </div>}
    </div>
    <div className="directory-all-work-footer"><Action onClick={onClose}>关闭</Action></div>
  </Modal>;
}
export function RoomPage() {
  const { workspace, user } = useTeam();
  const [params, setParams] = useSearchParams();
  const [create, setCreate] = useState(params.get("create") === "1");
  const [search, setSearch] = useState("");
  const rooms = useQuery({
    queryKey: ["team", workspace.id, "rooms", user.id, search],
    queryFn: () =>
      request(
        workspace.id,
        "/rooms?q=" + encodeURIComponent(search),
        Room.array(),
      ),
    refetchInterval: 3500,
  });
  const open = (room: string) => {
    const next = { view: "rooms", room };
    rememberTeamRoute(`/team/${workspace.slug}?${new URLSearchParams(next)}`);
    setParams(next);
  };
  const roomId = params.get("room");
  if (roomId) {
    const back = () => setParams({ view: "rooms" });
    return (
      <RoomBoundary key={[workspace.id, user.id, roomId].join(":")} onBack={back}>
        <Conversation id={roomId} back={back} />
      </RoomBoundary>
    );
  }
  return (
    <section>
      <header className="team-toolbar">
        <h1>会话</h1>
        <Action primary onClick={() => setCreate(true)}>
          新建会话
        </Action>
      </header>
      <Input
        aria-label="搜索会话"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="搜索会话名称或消息"
      />
      <Failure error={rooms.error} />
      {!rooms.error && rooms.data?.length === 0 && (
        <Empty>{search ? "没有匹配的会话" : "暂无会话"}</Empty>
      )}
      {!rooms.error &&
        rooms.data?.map((room) => (
          <button
            className="team-setting-row"
            key={room.id}
            onClick={() => open(room.id)}
          >
            {room.title}
            <small>{room.kind === "direct" ? "私聊" : "群聊"}</small>
          </button>
        ))}
      {create && <CreateRoom onClose={() => setCreate(false)} onOpen={open} />}
    </section>
  );
}
function CreateRoom({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const { workspace, user } = useTeam();
  const members = useTeamQuery(["members"], () =>
    teamApi.listMembers(workspace.id),
  );
  const projects = useTeamQuery(["projects"], () => teamApi.listProjects());
  const [title, setTitle] = useState(""),
    [selected, setSelected] = useState<string[]>([]),
    [project, setProject] = useState("");
  const create = useTeamAction(async () => {
    const result = await request(workspace.id, "/rooms", IDSchema, {
      title: title.trim(),
      kind: selected.length === 1 ? "direct" : "group",
      members: selected,
      project_id: project,
    });
    onOpen(result.id);
    onClose();
  });
  return (
    <Modal title="新建会话" onClose={onClose}>
      <Field label="会话名称">
        <Input
          value={title}
          maxLength={100}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label="所属项目">
        <Picker
          label="所属项目"
          value={project}
          onChange={setProject}
          options={[
            { value: "", label: "无关联项目" },
            ...(projects.data?.projects || []).map((p) => ({
              value: p.id,
              label: p.title,
            })),
          ]}
        />
      </Field>
      <h3>参与成员</h3>
      {members.data
        ?.filter((m) => m.user_id !== user.id)
        .map((m) => (
          <label className="team-setting-row" key={m.id}>
            <input
              type="checkbox"
              checked={selected.includes(m.user_id)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...selected, m.user_id]
                    : selected.filter((id) => id !== m.user_id),
                )
              }
            />
            {memberOptionLabel(m)} · {m.email}
          </label>
        ))}
      <Failure error={create.error || members.error || projects.error} />
      <Action onClick={onClose}>取消</Action>
      <Action
        primary
        disabled={!title.trim() || !selected.length || create.isPending}
        onClick={() => create.mutate()}
      >
        创建会话
      </Action>
    </Modal>
  );
}
function Conversation({ id, back }: { id: string; back: () => void }) {
  const { workspace, user } = useTeam();
  const navigate = useNavigate();
  const [historyLimit, setHistoryLimit] = useState(ROOM_HISTORY_PAGE);
  useEffect(() => {
    rememberTeamRoute(`/team/${workspace.slug}?${new URLSearchParams({ view: "rooms", room: id })}`);
  }, [workspace.slug, id]);
  useEffect(() => {
    // Drop a stuck send fingerprint so reopen does not replay a corrupt pending key.
    try {
      sessionStorage.removeItem(["mobilework", "room-draft", workspace.id, user.id, id, "pending"].join(":"));
    } catch {
      /* ignore */
    }
  }, [workspace.id, user.id, id]);
  const room = useQuery({
    queryKey: ["team", workspace.id, "rooms", user.id, id],
    queryFn: () => request(workspace.id, "/rooms/" + id, Detail),
    // Large rooms (200+ messages) thrash if we hard-poll the full transcript every 2s.
    refetchInterval: (query) => ((query.state.data?.messages.length || 0) > ROOM_HISTORY_PAGE ? 8000 : 2000),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const members = useTeamQuery(["members"], () =>
    teamApi.listMembers(workspace.id),
  );
  const [params, setParams] = useSearchParams();
  const [management,setManagement]=useState<"" | "members" | "settings">("");
  const settings=Boolean(management);
  const [confirmLeave,setConfirmLeave]=useState(false);
  const leave = useTeamAction(async () => {
    await request(workspace.id,"/rooms/"+id,IDSchema,{leave:true},"PUT");
    back();
  });
  const [linkPicker,setLinkPicker]=useState(false);
  const detachIssue=useTeamAction((issue:string)=>request(workspace.id,`/rooms/${id}/tasks/${issue}`,roomIssueLinkResult,undefined,"DELETE"));
  const [nextTitle,setNextTitle]=useState("");
  const [composingTitle,setComposingTitle]=useState(false);
  const projects=useTeamQuery(["projects"],()=>teamApi.listProjects(),settings);
  const [newProject,setNewProject]=useState("");
  const [confirmInvite,setConfirmInvite]=useState<{names:string;accept:()=>void} | null>(null);
  const [linksOpen,setLinksOpen]=useState(false);
  const [explicitGroup,setExplicitGroup]=useState(false);
  const [pendingNames,setPendingNames]=useState("");
  const [invitee,setInvitee]=useState("");
  type Participant = {id:string; name:string; agent:boolean; workHost?:string};
  const [removeTarget,setRemoveTarget]=useState<Participant|null>(null);
  const openedRoom=useRef<{revision:number; title:string; project:string; members:string[]}|null>(null);
  const writes=useRef(Promise.resolve());
  const configure=useTeamAction(async (edit: {title?:string; project?:string; createProject?:string; add?:Participant; remove?:Participant})=>{
    const opened=openedRoom.current;
    if(!opened) return;
    const save=writes.current.then(async ()=>{
      const title=(edit.title ?? opened.title).trim();
      const project=edit.project ?? opened.project;
      if(!title) throw Error("请输入会话名称");
      if(title===opened.title && project===opened.project && !edit.createProject && !edit.add && !edit.remove) return;
      const people=edit.add && !edit.add.agent ? [...new Set([...opened.members,edit.add.id])]
        : edit.remove && !edit.remove.agent ? opened.members.filter(uid=>uid!==edit.remove!.id) : undefined;
      const ack=await request(workspace.id,"/rooms/"+id,
        z.object({id:z.string(),revision:z.number(),title:z.string(),project_id:z.string().nullable()}),{
          revision:opened.revision,...(edit.add ? (edit.add.agent ? {invite_agent:edit.add.id} : {invite_member:edit.add.id}) : edit.remove&&!edit.remove.workHost ? (edit.remove.agent?{undo_agent:edit.remove.id}:{undo_member:edit.remove.id}) : {title,project_id:edit.createProject ? "" : project,new_project:edit.createProject,
          members:people,

          remove_work_hosts:edit.remove?.workHost ? [edit.remove.workHost] : undefined}),
        },"PUT");
      Object.assign(opened,{revision:ack.revision,title:ack.title,project:ack.project_id || "",members:people || opened.members});
      await room.refetch();
      if(openedRoom.current===opened){
        if(edit.createProject) setNewProject("");
        if(edit.add) setInvitee("");
        if(edit.remove) setRemoveTarget(null);
      }
    });
    writes.current=save.catch(()=>{});
    return save;
  });
  const saveTitle=()=>{
    if(!composingTitle && nextTitle.trim() && openedRoom.current && nextTitle.trim()!==openedRoom.current.title) configure.mutate({title:nextTitle});
  };
  useEffect(()=>{
    if(!settings || composingTitle || room.data?.owner_id!==user.id || !nextTitle.trim() || nextTitle.trim()===openedRoom.current?.title) return;
    const timer=window.setTimeout(saveTitle,500);
    return ()=>window.clearTimeout(timer);
  },[settings,nextTitle,composingTitle,room.data?.owner_id,user.id]);
  const lastMessage = room.data?.messages.at(-1)?.id;
  const scrollTo = params.get("message");
  useEffect(() => {
    if (!scrollTo || !room.data?.messages.length) return;
    const index = room.data.messages.findIndex((m) => m.id === scrollTo);
    if (index < 0) return;
    const need = room.data.messages.length - index;
    setHistoryLimit((n) => Math.max(n, need + 5));
  }, [scrollTo, room.data?.id, room.data?.messages]);
  useEffect(() => {
    if (scrollTo && room.data && room.isFetchedAfterMount && !room.error)
      locate("msg-" + scrollTo);
  }, [scrollTo, room.data?.id, room.isFetchedAfterMount, room.error, historyLimit]);
  const [panel, setPanel] = useState<"" | "search" | "work">("");
  const [copied,setCopied]=useState("");
  const [mention,setMention]=useState<"" | "all" | "people" | "agents" | "tasks">("");
  const [mentionTerm,setMentionTerm]=useState("");
  const [mentionIndex,setMentionIndex]=useState(0);
  const mentionBox=useRef<HTMLDivElement>(null);
  const mentionRange=useRef<{start:number;end:number}|null>(null);
  const draftKey = ["mobilework","room-draft",workspace.id,user.id,id].join(":");
  const [content, setDraft] = useState(() => sessionStorage.getItem(draftKey) || ""),

    [files, setFiles] = useState<File[]>([]);
  const squads=useTeamQuery(["squads"],()=>teamApi.listSquads(),!!mention||content.includes("@"));
  const [fileError,setFileError] = useState("");
  const composerMax = useComposerMaxChars();
  const overLimit = composerOverLimit(content, composerMax);
  const input=useRef<HTMLTextAreaElement>(null);
  const history=useRef<HTMLDivElement>(null);
  const authorized=!!room.data&&!room.error&&room.isFetchedAfterMount;
  useRoomRead(id,history,authorized,lastMessage,!scrollTo);
  const followLatest=useRef(true);
  useEffect(()=>{
    if (!scrollTo && followLatest.current && history.current)
      history.current.scrollTop=history.current.scrollHeight;
  },[lastMessage,scrollTo,authorized,linksOpen]);
  useEffect(()=>{
    const close=(event: KeyboardEvent)=>{
      if (event.key!=="Escape" || event.defaultPrevented || document.querySelector('[aria-modal="true"],[data-slot="select-content"]')) return;
      if(mention){setMention("");input.current?.focus();return}
      setPanel("");setManagement("");
    };
    window.addEventListener("keydown",close);return ()=>window.removeEventListener("keydown",close);
  },[mention]);
  useEffect(()=>{
    if(!mention)return;
    const dismiss=(e:PointerEvent)=>{
      if(e.target instanceof Node && !mentionBox.current?.contains(e.target) && !input.current?.contains(e.target) && !(e.target instanceof Element && e.target.closest("[data-room-mention-trigger]")))setMention("");
    };
    document.addEventListener("pointerdown",dismiss);
    return ()=>document.removeEventListener("pointerdown",dismiss);
  },[mention]);
  const agentTargetSchema=z.object({id:z.string().uuid(),name:z.string(),builtin:z.boolean(),label:z.string().optional(),nickname:z.string().optional(),online:z.boolean().optional(),host_id:z.string().optional()});
  const agents=useQuery({
    queryKey:["team",workspace.id,"room-mentions",id,user.id,room.data?.revision],
    queryFn:()=>request(workspace.id,"/rooms/"+id+"/mentions",agentTargetSchema.extend({joined:z.boolean()}).array()),
    enabled:!!room.data && !room.error,
    refetchOnWindowFocus:"always",
    refetchInterval:settings || !!mention ? 2500 : false,
  });
  const bringWork=useTeamAction(async()=>{
    await request(workspace.id,"/rooms/"+id+"/work",z.object({ok:z.literal(true),hosted:z.boolean()}),{});
    await room.refetch();
    await agents.refetch();
  });
  const leaveWork=useTeamAction(async()=>{
    await request(workspace.id,"/rooms/"+id+"/work",z.object({ok:z.literal(true),hosted:z.boolean()}),undefined,"DELETE");
    await room.refetch();
    await agents.refetch();
  });
  const [replyTo,setReplyTo]=useState<{id:string;content:string;label:string;agent?:z.infer<typeof agentTargetSchema>}|null>(null);
  const [nickEdit,setNickEdit]=useState<{id:string;name:string;value:string}|null>(null);
  function beginReply(next:NonNullable<typeof replyTo>){
    setReplyTo(next);
    selectTarget(next.agent || null);
    requestAnimationFrame(()=>input.current?.focus());
  }
  function clearReply(){
    if(replyTo?.agent) selectTarget(null);
    setReplyTo(null);
  }
  const saveNickname=useTeamAction(async()=>{
    if(!nickEdit)return;
    await request(workspace.id,"/rooms/"+id+"/agents/"+nickEdit.id,z.object({id:z.string(),nickname:z.string()}),{nickname:nickEdit.value.trim()},"PUT");
    setNickEdit(null);
    await room.refetch();
    await agents.refetch();
  });
  const mentionTasks=useTeamQuery(["room-mention-tasks"],()=>teamApi.listIssues({workspace_id:workspace.id,limit:40}),mention==="tasks"||mention==="all");
  const targetKey=draftKey+":agent";
  const [target,setTarget]=useState(()=>{
    try{return agentTargetSchema.nullable().parse(JSON.parse(sessionStorage.getItem(targetKey)||"null"))}catch{return null}
  });
  function selectTarget(t:typeof target){
    setTarget(t);
    if(t) sessionStorage.setItem(targetKey,JSON.stringify(t));else sessionStorage.removeItem(targetKey);
  }
  const inviteKey=draftKey+":invites";
  const inviteSchema=z.object({id:z.string().uuid(),name:z.string(),insert:z.string(),kind:z.enum(["member","squad"])}).array();
  const [chosenInvites,setInvites]=useState(()=>{
    try{return inviteSchema.parse(JSON.parse(sessionStorage.getItem(inviteKey)||"[]"))}catch{return []}
  });
  const invites=[...chosenInvites];
  // A typed, unambiguous mention follows the same confirmation path as a picker selection.
  for(const match of content.matchAll(/(?:^|\s)@([^\s@，。！？,:：!；;、]+)/gu)) {
    const token=match[1];
    if(/^(?:work|团队助手)$/i.test(token))continue;
    const matches=members.data?.filter(m=>m.name===token || m.email===token);
    if(matches?.length!==1)continue;
    const peer=matches[0];
    if(room.data?.members.includes(peer.user_id) || invites.some(item=>item.id===peer.user_id))continue;
    invites.push({kind:"member",id:peer.user_id,name:memberPrimary(peer) || peer.email,insert:token});
  }
  for(const squad of squads.data||[]){
    if(!squad.archived_at && contentNamesAgent(content,squad.name) && !invites.some(item=>item.id===squad.id)) {
      invites.push({kind:"squad",id:squad.id,name:squad.name,insert:squad.name});
    }
  }
  const saveInvites=(value:typeof invites)=>{
    setInvites(value);
    if(value.length) sessionStorage.setItem(inviteKey,JSON.stringify(value));else sessionStorage.removeItem(inviteKey);
  };
  const retainedInvites=(value:string)=>chosenInvites.filter(invite=>{
    const token="@"+invite.insert;
    return value.split(token).slice(1).some(tail=>!tail || /^[\s@，。！？,:：!；;、]/.test(tail));
  });
  const setContent=(value:string)=>{
    setDraft(value);
    const retained=retainedInvites(value);
    if(retained.length!==chosenInvites.length) saveInvites(retained);
    // Keep the agent pinned by "reply to AI"; only clear free @-selection when the mention disappears.
    if(target && !replyTo?.agent && !value.includes("@"+target.name))selectTarget(null);
    if(value) sessionStorage.setItem(draftKey,value);
    else sessionStorage.removeItem(draftKey);
  };
  const focusComposerEnd = () => requestAnimationFrame(() => {
    const el = input.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  });
  const fillReply = (value: string) => {
    const draft = value.trim();
    if (!draft) return;
    setMention("");
    const prior = content.trimEnd();
    if (prior !== draft && !prior.endsWith("\n" + draft)) {
      setContent(prior ? `${prior}\n${draft}` : draft);
    }
    focusComposerEnd();
  };
  useEffect(() => {
    const onFill = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text;
      if (text) fillReply(text);
    };
    window.addEventListener(SIDECHAT_FILL_COMPOSER, onFill);
    return () => window.removeEventListener(SIDECHAT_FILL_COMPOSER, onFill);
  }, [draftKey, content, chosenInvites, target, replyTo]);
  const [task, setTask] = useState<{ msg: string; description: string; title?:string } | null>(null);
  const [outgoing, setOutgoing] = useState<{ id: string; content: string } | null>(null);
  useEffect(()=>setPendingNames(""),[content,files,target,replyTo,chosenInvites]);
  // A direct conversation never implicitly adds its existing peer to a
  // message addressed to someone else. Management invites remain explicit.
  const directRecipients = () => {
    if(room.data?.kind!=="direct" || replyTo || !/(?:^|\s)@[^\s@]/u.test(content)) return [];
    return mentionTargets(content,[
      ...(members.data||[]).filter(m=>m.user_id!==user.id).map(m=>({kind:"member" as const,id:m.user_id,label:m.name||m.email,aliases:[m.email,memberPrimary(m)||""]})),
      ...(agents.data||[]).filter(a=>!a.builtin).map(a=>({kind:"agent" as const,id:a.id,label:a.name,aliases:[a.nickname||""]})),
      ...invites.filter(i=>i.kind==="squad").map(i=>({kind:"squad" as const,id:i.id,label:i.insert})),
    ]);
  };
  const namedAgents=(agents.data||[]).filter(a=>room.data?.kind==="group" && !a.builtin && (contentNamesAgent(content,a.name)||contentNamesAgent(content,a.nickname||"")));
  const send = useTeamAction(async (mode: "new" | "current" | "addressed" | "private-work") => {
    if (composerOverLimit(content, composerMax)) throw Error(`消息超过 ${composerMax} 字上限，请删减后再发送`);
    const recipients=directRecipients();
    const trigger = replyTo?.agent || target;
    if(namedAgents.some(a=>namedAgents.some(b=>a.id!==b.id && (a.nickname||a.name)===(b.nickname||b.name))))throw Error("有多个同名智能体，请在会话设置中为它们设置不同昵称。");
    await prepareMentionAgents(workspace.id,user.id,[...(trigger ? [{kind:"agent",id:trigger.id}] : []),...invites.filter(i=>i.kind==="squad"),...namedAgents.map(a=>({kind:"agent",id:a.id})),...recipients]);
    const attachments = await Promise.all(files.map(file=>readAttachment(file,file.name)));
    const key=draftKey+(mode==="new" ? ":new-pending" : ":pending");
    // An explicitly selected agent or reply also carries the mention in the message.
    const body = trigger ? withAgentMention(content, trigger) : content;
    const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([body,attachments,trigger?.id||"",replyTo?.id||"",namedAgents.map(a=>a.id).sort(),...invites.map(i=>[i.kind,i.id])])))),b=>b.toString(16).padStart(2,"0")).join("");
    const [priorFingerprint,priorId]=(sessionStorage.getItem(key)||"").split(":");
    const messageKey=priorFingerprint===fingerprint && priorId ? priorId : crypto.randomUUID();
    sessionStorage.setItem(key,fingerprint+":"+messageKey);
    // Show the sent bubble immediately; server echo replaces it after refetch.
    // Keep the draft and attachment queue until the server acknowledges it.
    // The response may be lost after commit; an identical retry must retain
    // both its content and request ID across a reload.
    if(mode==="current") setOutgoing({ id: messageKey, content: body });
    try {
      if(mode==="new" && explicitGroup) {
        if(mentionRoute(recipients,content)!=="group") throw Error("收件人已变更，请重新确认");
        const agents=recipients.filter(t=>t.kind==="agent").map(t=>t.id);
        const created=await request(workspace.id,"/rooms",IDSchema,{
          kind:"group",include_work:mentionsWork(content),title:`与 ${pendingNames} 的协作群`.slice(0,100),
          content:content.trim(),files:attachments,request_id:messageKey,project_id:room.data?.project_id||"",
          members:recipients.filter(t=>t.kind==="member").map(t=>t.id),
          squad_ids:recipients.filter(t=>t.kind==="squad").map(t=>t.id),
          agent_ids:agents,first_agent_id:agents[0],
        });
        navigate(`?view=rooms&room=${created.id}`);
      } else if(mode==="private-work") {
        if(recipients.length || !mentionsWork(content) || room.data?.kind!=="direct")throw Error("收件人已变化，请重新发送");
        const destination=await privateWorkMention(workspace.id,user.id,content.trim(),attachments,room.data.project_id||"",messageKey);
        navigate("?"+new URLSearchParams(destination));
      } else if(mode==="addressed") {
        if(recipients.length!==1 || recipients[0].kind==="squad") throw Error("请重新选择收件人");
        const destination=await privateMention(workspace,recipients[0],content.trim(),attachments,room.data?.project_id||"",messageKey);
        navigate("?"+new URLSearchParams(destination));
      } else if(mode==="new") {
        // Reuse only the roster. Never forward a reply reference or history to a new room.
        const created=await request(workspace.id,"/rooms",IDSchema,{
          kind:"group",source_room_id:id,title:`与 ${pendingNames} 的协作群`.slice(0,100),
          content:body,files:attachments,request_id:messageKey,
          members:invites.filter(i=>i.kind==="member").map(i=>i.id),
          squad_ids:invites.filter(i=>i.kind==="squad").map(i=>i.id),
          agent_ids:[...new Set([...namedAgents.map(a=>a.id),...(trigger?[trigger.id]:[])])],first_agent_id:trigger?.id||namedAgents[0]?.id,
        });
        navigate(`?view=rooms&room=${created.id}`);
      } else await request(workspace.id, "/rooms/" + id + "/messages", IDSchema, {
        content: body,
        files: attachments,
        agent_id: trigger?.id,
        mentioned_agents:namedAgents.map(a=>a.id),
        reply_to: replyTo?.id,
        invite_members: invites.filter(i => i.kind === "member").map(i => i.id).sort(),
        invite_squads: invites.filter(i => i.kind === "squad").map(i => i.id).sort(),
        request_id: messageKey,
      });
      setContent("");
      setFiles([]);setFileError("");
      clearReply();
      sessionStorage.removeItem(key);
      if(mode==="current") await room.refetch();
    } finally {
      setOutgoing(null);
    }
  });
  const openIssue = (issue: string) =>
    navigate(`/team/${workspace.slug}/issue/${issue}`);
  const download = useTeamAction(
    async ({ msg, name }: { msg: string; name: string }) => {
      const r = await teamFetch(
        teamServer + "/api/workbench/room-files/" + msg,
        { headers: { "X-Workspace-ID": workspace.id } },
      );
      if (!r.ok) throw Error("文件不可用");
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  );
  const confirmProposal=useTeamAction(async({msg,proposal}:{msg:string;proposal:z.infer<typeof proposalSchema>})=>{
    await request(workspace.id,`/room-messages/${msg}/task`,IDSchema,{
      ...proposal, project_id:room.data?.project_id ?? null, request_id:crypto.randomUUID(), status:"todo", priority:"medium"
    });
    await room.refetch();
  });
  const retryWork = useTeamAction(async ({msg,agentId}: {msg:string;agentId?:string}) => {
    await request(
      workspace.id,
      "/room-messages/" + msg + "/retry"+(agentId?"?agent_id="+encodeURIComponent(agentId):""),
      z.object({ status: z.string() }),
      {},
    );
    await room.refetch();
  });
  const patrol = useWorkPatrolScope("room", id, room.data?.kind === "group");
  if(room.error instanceof WorkbenchAccessError)return <section className="v3-room-unavailable" aria-label="会话详情">
    <div role="alert"><h3>无法访问此会话</h3><p>你不是该会话的参与者，请联系会话成员。</p></div>
    <Action onClick={back}><ArrowLeft size={14}/>返回会话</Action>
  </section>;
  if(room.error)return <section className="v3-room-unavailable"><Failure error={room.error} retry={()=>void room.refetch()}/><Action onClick={back}>返回会话</Action></section>;
  if(!authorized || !room.data)return <section className="v3-room-unavailable" role="status">正在读取会话…</section>;
  const allMessages = room.data.messages;
  const hiddenCount = Math.max(0, allMessages.length - historyLimit);
  const visibleMessages = hiddenCount ? allMessages.slice(hiddenCount) : allMessages;
  const visibleMembers=(members.data || []).filter(m=>room.data.members.includes(m.user_id));
  const presence=room.data.member_presence || {};
  const nicknames=room.data.agent_nicknames || {};
  const participantName=(uid:string)=>{
    const member=visibleMembers.find(m=>m.user_id===uid);
    const real=presence[uid]?.real_name?.trim() || member?.real_name?.trim();
    if(real) return real;
    return memberPrimary(member) || "成员";
  };
  const canEdit=room.data.owner_id===user.id;
  const removable=new Set(room.data.removable);
  const availableAgents=agents.data || [];
  const workHosts=room.data.work_hosts || [];
  // Mentions may return one Work row per host × runtime; prefer this user's host.
  const workAgent=
    availableAgents.find(agent=>agent.builtin && agent.host_id===user.id) ||
    availableAgents.find(agent=>agent.builtin);
  const joinedAgents=availableAgents.filter(agent=>!agent.builtin && agent.joined);
  const workParticipants=workHosts.map(host=>({
    id:workAgent?.id || host.user_id,
    hostId:host.user_id,
    name:`${host.name}的 Work 助手`,
    online:!!host.online,
  }));
  const isDirect=room.data.kind === "direct";
  const isMixed=!isDirect && (joinedAgents.length > 0 || workParticipants.length > 0);
  const directPeer=visibleMembers.find(member=>member.user_id!==user.id);
  const memberSummary=room.data.members.length+joinedAgents.length+workParticipants.length;
  const placeholder=isDirect
    ? `发送消息给 ${memberPrimary(directPeer) || "对方"}…`
    : "发送消息，@成员协作，@智能体参与工作";
  const ownWorkHosted=workHosts.some(host=>host.user_id===user.id);
  const ownWork=!!workAgent && !ownWorkHosted ? workAgent : undefined;
  const memberAgentName=(agent:typeof availableAgents[number])=>{
    if(!agent.builtin && (nicknames[agent.id] || agent.nickname)) return nicknames[agent.id] || agent.nickname || agent.name;
    return agent.label || (agent.builtin ? `${participantName(user.id)}的 Work 助手` : agent.name);
  };
  const mentionAgentLabel=(agent:RoomStickyAgent)=>{
    if(!agent.builtin) return nicknames[agent.id] || agent.nickname || agent.name;
    if(agent.host_id===user.id || agent.name==="Work") return "Work · 我的助手";
    return agent.label || agent.name;
  };
  const addInvitee=()=>{
    const agent=invitee.startsWith("agent:") ? availableAgents.find(row=>row.id===invitee.slice(6) && !row.builtin) : undefined;
    if(!invitee || (invitee.startsWith("agent:") && !agent)) return;
    const add=agent ? {id:agent.id,name:memberAgentName(agent),agent:true} : {id:invitee,name:memberPrimary(members.data?.find(m=>m.user_id===invitee))||"所选成员",agent:false};
    setConfirmInvite({names:add.name,accept:()=>configure.mutate({add})});
  };
  const openSettings=(next: "members" | "settings")=>{
    if(management){setManagement("");return;}
    const current=room.data;
    openedRoom.current={revision:current.revision,title:current.title,project:current.project_id || "",members:current.members};
    setPanel("");setMention("");setManagement(next);setInvitee("");setNewProject("");setComposingTitle(false);setNextTitle(current.title);setRemoveTarget(null);setLinkPicker(false);detachIssue.reset();configure.reset();
  };
  const togglePanel=(next:typeof panel)=>{setManagement("");setMention("");setPanel(current=>current===next ? "" : next);};
  const summarizeDiscussion=()=>{
    if(!lastMessage) return;
    setTask({msg:lastMessage,description:""});
  };
  const copyLink=async()=>{try{await navigator.clipboard.writeText(location.href);setCopied("已复制")}catch{setCopied("请从地址栏复制")}};
  const people=members.data || [];
  const everyoneOption={
    id:"__everyone__",
    name:"全体成员",
    insert:"全体成员",
    joined:true,
    detail:"提醒会话中的全部成员",
    kind:"everyone" as const,
    agent:undefined as undefined,
    issue:undefined as undefined|{id:string;title:string},
  };
  const mentionOptions = [
    ...(isDirect && (mention==="all" || mention==="agents") ? [{
      id:"__work__",kind:"work" as const,name:"Work · 团队助手",insert:"Work",joined:true,
      detail:"单独发送到团队助手，不共享私聊历史",agent:undefined,issue:undefined,
    }] : []),
    ...((mention==="all"||mention==="people") && room.data.kind==="group" ? [everyoneOption] : []),
    ...(mention==="all"||mention==="people" ? [...people].sort((a,b)=>Number(room.data.members.includes(b.user_id))-Number(room.data.members.includes(a.user_id))).map(m=>{
      const display=presence[m.user_id]?.real_name?.trim() || memberPrimary(m) || m.email;
      const secondary=memberSecondary(m) || (display!==m.name ? m.name : "");
      return {
      id:m.user_id,name:display,insert:people.filter(other=>other.name===m.name).length>1 || m.name==="Work" ? m.email : m.name || m.email,
      joined:room.data.members.includes(m.user_id),detail:(secondary?`${secondary} · `:"")+m.email+(presence[m.user_id]?.online?" · 在线":""),kind:"member" as const,agent:undefined,issue:undefined as undefined|{id:string;title:string},
    };}) : []),
    ...(mention==="all"||mention==="agents" ? availableAgents.map(agent=>({
      id:agent.id+(agent.host_id ? ":"+agent.host_id : ""),
      name:mentionAgentLabel(agent),
      insert:agent.nickname || agent.name,
      joined:agent.joined,
      detail:(agent.builtin ? (agent.label || "") : (agent.label && agent.label!==agent.name ? agent.label : ""))+(agent.online?" · 在线":" · 离线"),
      kind:"agent" as const,
      agent,
      issue:undefined as undefined|{id:string;title:string},
    })) : []),
    ...(mention==="all"||mention==="agents" ? (squads.data || []).filter(s=>!s.archived_at).map(s=>({id:s.id,name:s.name,insert:s.name,joined:false,detail:"",kind:"squad" as const,agent:undefined,issue:undefined as undefined|{id:string;title:string}})) : []),
    ...(mention==="all"||mention==="tasks" ? (mentionTasks.data?.issues || []).slice(0,20).map((issue)=>({
      id:issue.id,
      name:issue.title,
      insert:issue.identifier || issue.title,
      joined:false,
      detail:issue.identifier || "任务",
      kind:"task" as const,
      agent:undefined,
      issue:{id:issue.id,title:issue.title},
    })) : []),
  ].filter(option=>{
    const term=mentionTerm.toLocaleLowerCase();
    if(!term) return true;
    if(option.kind==="everyone") return "全体成员".includes(mentionTerm) || "所有人".includes(mentionTerm) || "all".includes(term) || "everyone".includes(term);
    return (option.name+" "+option.detail+" "+option.insert).toLocaleLowerCase().includes(term);
  });
  const chooseMention=(option:typeof mentionOptions[number])=>{
    const el=input.current, start=mentionRange.current?.start ?? el?.selectionStart ?? content.length;
    const end=mentionRange.current?.end ?? el?.selectionEnd ?? start;
    const before=content.slice(0,start);
    if(option.kind==="task" && option.issue){
      const card="[【任务："+option.issue.title+"】](#/team/"+workspace.slug+"/issue/"+option.issue.id+")";
      const prefix=before+(before && !/\s$/.test(before) ? " " : "")+card+" ";
      setContent(prefix+content.slice(end));
      setMention("");
      requestAnimationFrame(()=>{const node=input.current;node?.focus();node?.setSelectionRange(prefix.length,prefix.length);});
      return;
    }
    const prefix=before+(before && !/\s$/.test(before) ? " " : "")+"@"+option.insert+" ";
    const value=prefix+content.slice(end);
    setContent(value);
    if(option.agent) selectTarget(option.agent);
    if(option.kind==="work")selectTarget(null);
    if((option.kind==="member"||option.kind==="squad") && !option.joined) saveInvites([...retainedInvites(value).filter(i=>i.kind!==option.kind || i.id!==option.id),{id:option.id,name:option.name,insert:option.insert,kind:option.kind}]);
    setMention("");
    requestAnimationFrame(()=>{el?.focus();el?.setSelectionRange(prefix.length,prefix.length)});
  };
  function handleMentionKey(e:ReactKeyEvent<HTMLInputElement|HTMLTextAreaElement>){
    if(!mention || e.nativeEvent.isComposing) return false;
    if(e.key==="Escape"){
      e.preventDefault();setMention("");input.current?.focus();return true;
    }
    if(e.key==="ArrowDown" || e.key==="ArrowUp"){
      e.preventDefault();const count=mentionOptions.length;
      if(count){
        const next=(mentionIndex+(e.key==="ArrowDown"?1:count-1))%count;
        setMentionIndex(next);
        mentionBox.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({block:"nearest"});
      }
      return true;
    }
    if(e.key==="Enter"&&!e.shiftKey){
      if(e.currentTarget===input.current && /^(work|团队助手)$/i.test(mentionTerm)) {setMention("");return false;}
      e.preventDefault();const option=mentionOptions[mentionIndex];if(option)chooseMention(option);return true;
    }
    return false;
  }
  const draftTask=(description:string)=>{
    setMention("");clearReply();selectTarget(null);
    const prior = (content.startsWith(conversationTaskPrompt)
      ? content.slice(conversationTaskPrompt.length) : content).trim();
    const draft = description.trim();
    const context = prior === draft || prior.endsWith("\n" + draft) ? "" : draft;
    setContent([conversationTaskPrompt, prior, context].filter(Boolean).join("\n"));
    focusComposerEnd();
  };
  const openMention=(kind:"people"|"agents"|"tasks")=>{
    mentionRange.current=null;setMentionTerm("");setMentionIndex(0);setMention(mention===kind?"":kind);requestAnimationFrame(()=>mentionBox.current?.querySelector("input")?.focus());
  };
  const readMention=(el:HTMLTextAreaElement)=>{
    const fragment=el.value.slice(0,el.selectionStart).match(/(?:^|\s)@([^@\s]*)$/u);
    if(!fragment){mentionRange.current=null;setMention("");return;}
    const suffix=el.value.slice(el.selectionEnd).match(/^[^@\s]*/u)?.[0] || "";
    mentionRange.current={start:el.selectionStart-fragment[1].length-1,end:el.selectionEnd+suffix.length};
    setMentionTerm(fragment[1]);setMentionIndex(0);setMention("all");
  };
  return (
    <section className={"v3-room"+(panel || management ? " room-with-panel" : "")}>
      <div className="room-main">
      <ConversationHeader title={room.data.title} badge={isDirect ? "私聊" : "群聊"} panel={panel} onPanel={togglePanel}
        project={room.data.project_id && <><button className="room-project" onClick={()=>navigate(`?view=projects&project=${room.data.project_id}`)}><Folder size={14}/><span>{room.data.project_title || "所属项目"}</span></button><ChevronRight size={13}/></>}
        mode={<><button type="button" className="room-link-toggle" aria-label="关联任务" title="关联任务" aria-expanded={linksOpen} aria-controls={linksOpen ? "room-linked-tasks" : undefined} onClick={()=>setLinksOpen(!linksOpen)}><ListTodo size={15}/><span>关联任务（{room.data.linked_tasks.length}）</span></button>{patrol.control}</>}
        actions={<>
        <button aria-label="查看参与成员" className="room-people" title={[...visibleMembers.map(m=>participantName(m.user_id)),...workParticipants.map(host=>host.name),...joinedAgents.map(memberAgentName)].join("、")} aria-expanded={settings} onClick={()=>openSettings("members")}>
          <span>{visibleMembers.slice(0,3).map(m=>{const label=memberPrimary(m)||m.name||"";return <i key={m.id} data-tone={avatarTone(label)}>{label.slice(0,1)}</i>;})}{[...workParticipants,...joinedAgents].slice(0,Math.max(0,3-visibleMembers.length)).map(agent=><i key={"hostId" in agent ? agent.hostId : agent.id}><img src={workAvatar} alt=""/></i>)}</span>{memberSummary}
        </button>
        <button aria-label="会话设置" aria-expanded={settings} onClick={()=>openSettings("settings")}><Settings size={17}/></button>
      </>}/>
      <Failure error={patrol.error}/>
      {linksOpen && <section id="room-linked-tasks" className="room-linked" aria-labelledby="room-linked-heading">
        <header><h2 id="room-linked-heading">{isDirect ? "本会话" : "本群"}关联任务（{room.data.linked_tasks.length} 项）</h2>
          <button type="button" aria-label="收起关联任务" onClick={()=>setLinksOpen(false)}><X size={16}/></button>
        </header>
        {!room.data.linked_tasks.length && <div className="room-linked-empty">
          <span>暂无关联任务</span>
          {canEdit && <button type="button" onClick={()=>setLinkPicker(true)}><Plus size={14}/>关联已有任务</button>}
        </div>}
        <div className="room-linked-grid">{room.data.linked_tasks.map(t=>{
          const state=t.status && (taskStatus[t.status] || t.status);
          return <button type="button" key={t.id} data-status={t.status} onClick={()=>openIssue(t.id)}>
            <strong>{t.identifier}</strong>{state && <span>{state}</span>}<b>{t.title}</b><small>负责：{t.owner || "未指定"} · 执行：{t.executor || "未指定"}</small>
          </button>;
        })}</div>
      </section>}
      <div className="room-history" ref={history} onScroll={e=>{const el=e.currentTarget;followLatest.current=el.scrollHeight-el.scrollTop-el.clientHeight<90;}}>
      {!room.data.messages.length&&!outgoing&&<Empty>暂无消息</Empty>}
      {hiddenCount > 0 && (
        <button
          type="button"
          className="room-system-message"
          style={{cursor:"pointer",border:0,background:"transparent",width:"100%"}}
          onClick={() => setHistoryLimit((n) => n + ROOM_HISTORY_PAGE)}
        >
          还有 {hiddenCount} 条更早的消息，点击加载
        </button>
      )}
      {visibleMessages.map((m,index) => {
        const background = m.upgraded || m.invited?.length ? allMessages.slice(0,hiddenCount+index)
          .filter(row=>!row.hidden && row.content.trim()).slice(-3).map(row=>({
            id:row.id,name:participantName(row.sender_id),text:row.content.slice(0,100),answer:row.work?.answer?.slice(0,140),
          })) : [];
        const proposal=roomTaskProposal(m.content,m.work?.answer);
        const silentRelay = !!m.hidden;
        const agentBusy = silentRelay && m.agent && !m.agent.answer && m.agent.status !== "failed" && m.agent.status !== "completed";
        return (
          <MessageBoundary key={m.id}>
          <Fragment>
          {!!background.length && <div className="room-background"><strong>前文背景摘要</strong>
            {background.map(row=><div key={row.id}>{row.name}：{row.text}{row.answer && <div>团队助手：{row.answer}</div>}</div>)}
          </div>}
          {m.upgraded && <p className="room-system-message">已升级为群聊（新成员可查看完整历史记录）</p>}
          {!!m.invited?.length && <p className="room-system-message">{participantName(m.sender_id)} 邀请 {m.invited.join("、")} 加入会话</p>}
          {agentBusy && <p className="room-system-message">自动任务执行中…</p>}
          {!silentRelay && <article
            className={"room-message"+(m.sender_id===user.id?" room-mine":"")}
            tabIndex={-1}
            id={"msg-" + m.id}
          >
            <header>
              {m.sender_id!==user.id && <i className={"room-avatar"+(presence[m.sender_id]?.online?" is-online":"")} data-tone={avatarTone(participantName(m.sender_id))}>{participantName(m.sender_id).slice(0,1)}</i>}
              <strong>{participantName(m.sender_id)}</strong><time dateTime={m.created_at}>{new Date(m.created_at).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit", hour12:false})}</time>
            </header><div className="room-message-body">
            <div className="room-message-payload">
            {m.reply_to && <button type="button" className="room-reply-quote" onClick={()=>locate("msg-"+m.reply_to!.id)}>
              <span><strong>{m.reply_to.name || participantName(m.reply_to.sender_id)}</strong>{m.reply_to.content || "附件"}</span>
            </button>}
            {m.content && <div className={isEmojiStickerMessage(m.content)?"room-emoji-sticker":undefined}><TeamMarkdown content={m.content} images={false}/></div>}
            {m.files.map(f=>isImageName(f.filename)
              ? <RoomImage key={f.id} id={f.id} name={f.filename} workspace={workspace.id}/>
              : <button key={f.id} className="room-file" aria-label={f.filename} onClick={()=>download.mutate({msg:f.id,name:f.filename})}><i><FileText size={20}/></i><span><strong>{f.filename}</strong><small>附件 · 点击下载</small></span><ArrowUpRight size={13}/></button>)}
            </div>
            {!!m.tasks.length && <div className="room-message-tasks">{m.tasks.map(issue => {
              const task = room.data.linked_tasks.find(task => task.id === issue);
              const status = task?.status && (taskStatus[task.status] || task.status);
              return <button type="button" className="room-task-link" key={issue} onClick={() => openIssue(issue)}>
                {task?.identifier ? <strong>{task.identifier}</strong> : <ListTodo size={14}/>}
                <span>{task?.title || "查看任务"}</span>{status && <small>{status}</small>}
              </button>;
            })}</div>}
            <div className="room-message-foot">
              <button type="button" className="room-message-action" title="回复" aria-label="回复此消息"
                onClick={()=>beginReply({id:m.id,content:m.content,label:participantName(m.sender_id)})}><CornerDownRight size={14}/><span>回复</span></button>
              {!!m.content && <button type="button" className="room-message-action" title="复制消息" aria-label="复制消息"
                onClick={()=>void copyText(m.content)}><Copy size={14}/></button>}
              <button type="button" className="room-message-action room-save-task" title="将此消息整理为任务" aria-label="将此消息整理为任务"
                onClick={() => setTask({msg:m.id,description:""})}><ListTodo size={14}/>沉淀到任务</button>
            </div>
            {patrol.findings?.[m.id] && <WorkHelpFinding analysis={patrol.findings[m.id]} onDismiss={() => patrol.dismiss.mutate(m.id)}/>}
            {patrol.sync?.filter(finding => finding.sourceId === m.id).map(finding => <WorkSyncFinding key={finding.id} roomId={id} finding={finding}
              inviteEmail={members.data?.find(member=>member.user_id===finding.ownerId)?.email}
              onInvited={()=>room.refetch()}/>)}
            {m.sender_id===user.id && <MessageReceipts roomId={id} messageId={m.id} direct={isDirect}
              readCount={m.read_count} recipientCount={m.recipient_count}/>}
          </div></article>}
            {(m.agent_replies??(m.agent?[m.agent]:[])).map(responder=>(
              <article key={responder.id} className="room-message room-agent-reply" aria-label={responder.name+" 回复"}>
                <header><i className="room-avatar"><img src={workAvatar} alt=""/></i><strong>{responder.name}</strong><span className="room-kind">智能体</span></header>
                <div className="room-message-body">
                {responder.consultation.length>0&&<details className="room-consultation"><summary>小队协作 · {responder.consultation.filter(c=>c.status==="已参与").length} 位参与</summary>{responder.consultation.map((c,i)=><div key={i}>{c.name} · {c.status}</div>)}</details>}
                {responder.status === "failed" && (responder.error || responder.answer) ? <div className="room-execution-error" role="alert"><p>{executionErrorMessage(responder.error || responder.answer)}</p><details><summary>查看错误详情</summary><pre>{responder.error || responder.answer}</pre></details></div> : responder.answer ? <div className="room-message-payload"><CollapsibleAnswer content={responder.answer}/></div> : <p>
                  {responder.error ||
                    {
                      pending: "等待派发",
                      dispatching: "正在请求执行",
                      dispatched: "已派发，等待执行器启动",
                      queued: "已入队",
                      running: "执行中",
                      waiting_mcp_confirmation: "等待高危外发确认",
                      completed: "已完成",
                      failed: "执行失败",
                      cancelled: "已取消",
                      canceled: "已取消",
                    }[responder.status] ||
                    responder.status}
                </p>}
                {responder.error &&
                  responder.status === "failed" &&
                  m.sender_id === user.id && (
                    <Action
                      disabled={retryWork.isPending}
                      onClick={() => retryWork.mutate({msg:m.id,agentId:responder.id})}
                    >
                      重试派发
                    </Action>
                  )}
                {(responder.answer || responder.status==="completed" || responder.status==="failed") && <div className="room-message-foot">
                  <button type="button" className="room-message-action" title="回复并继续调用" aria-label={"回复 "+responder.name}
                    onClick={()=>{
                      const agent=availableAgents.find(a=>a.id===responder?.id) || (responder?.id ? {id:responder.id,name:responder.name,builtin:false as const} : undefined);
                      beginReply({id:m.id,content:responder?.answer || m.content,label:responder?.name || "智能体",agent});
                    }}><CornerDownRight size={14}/><span>回复</span></button>
                  {!!responder.answer && <button type="button" className="room-message-action" title="复制回复" aria-label="复制回复" onClick={()=>void copyText(responder!.answer)}><Copy size={14}/></button>}
                </div>}
                </div>
              </article>
            ))}
            {m.work && (
              <article className="room-message room-agent-reply" aria-label="Work 回复">
                <header><i className="room-avatar"><img src={workAvatar} alt=""/></i><strong>{participantName(m.sender_id)+"的 Work 助手"}</strong></header>
                <div className="room-message-body">
                {m.work.status === "completed" && !proposal ? <div className="room-message-payload"><CollapsibleAnswer content={m.work.answer || ""}/></div> : <p>
                  {m.work.status === "completed"
                    ? "已根据会话整理出以下任务建议。"
                    : m.work.status === "failed"
                      ? m.work.failure
                      : m.work.status === "running"
                        ? "正在处理"
                        : "已排队"}
                </p>}
                {proposal && <div className="room-task-proposal">
                  <header><span><ListTodo size={14}/>任务建议</span>{!!m.tasks.length && <small>已创建</small>}</header><h3>{proposal.title}</h3><p>{proposal.description}</p>
                  {room.data.kind==="direct" && !m.tasks.length && <small>创建后的任务在协作空间可见，请确认不要包含私聊敏感信息。</small>}
                  {!m.tasks.length && <div className="room-task-proposal-actions">
                    <button type="button" disabled={confirmProposal.isPending} onClick={()=>setTask({msg:m.id,...proposal})}>编辑后创建</button>
                    <button type="button" className="room-proposal-create" disabled={confirmProposal.isPending} onClick={()=>confirmProposal.mutate({msg:m.id,proposal})}><Plus size={13}/>{confirmProposal.isPending ? "创建中…" : "创建任务"}</button>
                  </div>}
                </div>}
                {m.work.status === "failed" && m.sender_id === user.id && (
                  <Action
                    disabled={retryWork.isPending}
                    onClick={() => retryWork.mutate({msg:m.id})}
                  >
                    重试
                  </Action>
                )}
                {(m.work.status==="completed" || m.work.status==="failed") && <div className="room-message-foot">
                  <button type="button" className="room-message-action" title="回复并继续调用 Work" aria-label="回复 Work 助手"
                    onClick={()=>{
                      const agent=workAgent || availableAgents.find(a=>a.builtin);
                      beginReply({
                        id:m.id,
                        content:m.work?.answer || m.content,
                        label:participantName(m.sender_id)+"的 Work 助手",
                        agent:agent ? {...agent,name:agent.name || "Work"} : undefined,
                      });
                    }}><CornerDownRight size={14}/><span>回复</span></button>
                  {!!m.work.answer && <button type="button" className="room-message-action" title="复制回复" aria-label="复制回复" onClick={()=>void copyText(m.work!.answer || "")}><Copy size={14}/></button>}
                </div>}
                </div>
              </article>
            )}
          </Fragment>
          </MessageBoundary>
        );})}
      {outgoing && !room.data.messages.some((m) => m.id === outgoing.id) && (
        <article className="room-message room-mine" aria-busy="true">
          <header>
            <strong>{participantName(user.id)}</strong>
            <time>发送中</time>
          </header>
          <div className="room-message-body">
            <div className="room-message-payload">
              <TeamMarkdown content={outgoing.content} images={false}/>
            </div>
          </div>
        </article>
      )}
      </div><div className="room-composer-wrap">
      {pendingNames && <InviteCard names={pendingNames} mode={explicitGroup ? "create" : isDirect ? "upgrade" : "invite"} pending={send.isPending}
        onCancel={()=>{setPendingNames("");send.reset();input.current?.focus()}}
        onNew={()=>send.mutate("new")} onConfirm={()=>send.mutate("current")}/>}
      <ConversationComposer as="form" className="room-composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (send.isPending || overLimit || (!content.trim() && !files.length)) return;
          try {
            const recipients=directRecipients();
            const group=mentionRoute(recipients,content)==="group";
            setExplicitGroup(group);
            if(group){
              const labels=recipients.map(t=>t.label);
              if(mentionsWork(content)) labels.push("团队助手");
              setPendingNames(labels.join("、"));return;
            }
            if(isDirect && !replyTo && !content.startsWith(conversationTaskPrompt) && !recipients.length && mentionsWork(content)) {
              send.mutate("private-work");return;
            }
            if(mentionRoute(recipients)==="agent-chat" || (mentionRoute(recipients)==="direct"&&!room.data.members.includes(recipients[0].id))) {
              send.mutate("addressed");return;
            }
          } catch {send.mutate("addressed");return;}
          const names=invites.map(i=>i.name);
          for(const agent of namedAgents)if(!agent.joined && agent.id!==target?.id)names.push(memberAgentName(agent));
          if(target && !availableAgents.some(a=>a.id===target.id && a.joined)) names.push(target.name);
          if(names.length) setPendingNames(names.join("、"));
          else send.mutate("current");
        }}
      >
        {content.startsWith(conversationTaskPrompt) && <div className="room-call-draft">本条调用 <span><Bot size={14}/>团队助手</span><button type="button" aria-label="取消任务草拟" onClick={()=>setContent(content.slice(conversationTaskPrompt.length).trimStart())}><X size={14}/></button></div>}
        {replyTo && <div className="room-reply-draft" role="status">
          <i><CornerDownRight size={14}/></i>
          <span><strong>回复 {replyTo.label}{replyTo.agent?" · 将继续调用":""}</strong>{replyTo.content || "附件"}</span>
          <button type="button" aria-label="取消回复" onClick={clearReply}><X size={14}/></button>
        </div>}
        {!!files.length && <div className="room-file-queue">{files.map((f,i)=><button type="button" key={i} disabled={send.isPending} aria-label={"移除附件 "+f.name} onClick={()=>{setFiles(files.filter((_,index)=>index!==i));}}><FileText size={14}/>{f.name}<X size={12}/></button>)}</div>}
        {fileError && <small role="alert">{fileError}</small>}
        <Textarea
          ref={input} placeholder={placeholder} aria-label="会话消息"
          value={content}
          disabled={send.isPending}
          aria-expanded={!!mention} aria-controls={mention ? "room-mention-options" : undefined}
          onChange={(e) => {setContent(e.target.value);readMention(e.currentTarget);}}
          onClick={e=>{if(mention)readMention(e.currentTarget);}}
          onPaste={(e)=>{
            if(send.isPending)return;
            const pasted=Array.from(e.clipboardData?.files||[]).filter(f=>f.type.startsWith("image/"));
            if(!pasted.length)return;
            e.preventDefault();
            if(files.length+pasted.length>4 || pasted.some(f=>f.size>3*1024*1024)){setFileError("每条消息最多四个附件，单个文件上限 3 MB");return}
            setFiles([...files,...pasted]);setFileError("");
          }}
          onKeyDown={(e) => {
            if(e.nativeEvent.isComposing)return;
            if(handleMentionKey(e))return;
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <ConversationTools className="room-actions"><label title="添加附件"><Plus size={18}/><input hidden type="file" multiple accept="image/*,*/*" aria-label="添加附件" disabled={send.isPending} onChange={e=>{
          const added=Array.from(e.target.files || []);e.target.value="";
          if(files.length+added.length>4 || added.some(f=>f.size>3*1024*1024)){setFileError("每条消息最多四个附件，单个文件上限 3 MB");return}
          setFiles([...files,...added]);setFileError("");
        }}/></label>
      <button type="button" disabled={send.isPending} data-room-mention-trigger aria-label="提及成员" title="提及成员" onClick={()=>openMention("people")}><AtSign size={16}/><span>成员</span></button>
      <button type="button" disabled={send.isPending} data-room-mention-trigger aria-label="智能体" title={isMixed ? "提及智能体" : "加入智能体协作"} onClick={()=>openMention("agents")}><Bot size={16}/><span>智能体</span></button>
      <button type="button" disabled={send.isPending} aria-label="转为任务" title="转为任务" onClick={() => draftTask("")}><ListTodo size={15}/><span>转为任务</span></button>
        <button className="room-send" aria-label="发送消息" disabled={send.isPending || overLimit || (!content.trim() && !files.length)}>
          <ConversationSendGlyph/>
        </button></ConversationTools>
      {mention && <div className="room-mentions" role="dialog" aria-label="提及成员、智能体、任务或小队" ref={mentionBox}>
        <header><Search size={15}/><input aria-label="搜索协作者" placeholder="搜索成员、智能体、任务与小队" value={mentionTerm} onChange={e=>{setMentionTerm(e.target.value);setMentionIndex(0);}} onKeyDown={handleMentionKey}/><button type="button" aria-label="关闭成员选择" onClick={()=>{setMention("");input.current?.focus();}}><X size={15}/></button></header>
        <nav aria-label="协作者类型">{([['all','全部'],['people','成员'],['agents','智能体'],['tasks','任务']] as const).map(([kind,label])=><button key={kind} type="button" aria-pressed={mention===kind} onClick={()=>{setMention(kind);setMentionIndex(0);}}>{label}</button>)}</nav>
        <div id="room-mention-options" className="room-mention-options" role="listbox" aria-label="协作者">
          {mentionOptions.map((option,i)=>{
            const status=option.kind==="everyone" || option.kind==="work" ? option.detail : isDirect && (option.kind==="member"||option.kind==="agent") ? "单独发送私聊" : option.joined ? "已在会话" : option.kind==="member" ? "发送后邀请加入" : option.kind==="squad" ? "小队 · 邀请全队加入" : option.kind==="task" ? "插入任务卡片" : option.agent?.builtin ? "我的 Work 助手 · 邀请加入" : "智能体 · 邀请加入";
            const hint=option.kind==="member" && option.detail ? option.detail.replace(/ · 在线$/,"") : "";
            return <button key={option.kind+":"+option.id} type="button" role="option" aria-selected={mentionIndex===i} onMouseEnter={()=>setMentionIndex(i)} onMouseDown={e=>e.preventDefault()} onClick={()=>chooseMention(option)}>
            {option.kind==="everyone" ? <Users size={16}/> : option.kind==="agent" || option.kind==="work" ? <Bot size={16}/> : option.kind==="squad" ? <Network size={16}/> : option.kind==="task" ? <ListTodo size={16}/> : <i className="room-avatar" data-tone={avatarTone(option.name)}>{option.name.slice(0,1)}</i>}
            <span>{option.kind==="everyone" ? "@全体成员" : option.name}<small>{option.kind==="everyone" ? status : hint ? `${hint} · ${status}` : status}</small></span>
          </button>;})}
          {!mentionOptions.length && <p>{mention==="tasks" ? "没有可提及的任务" : "没有可提及的协作者"}</p>}
        </div><Failure error={agents.error || members.error || squads.error || mentionTasks.error}/>
        <footer>发送后邀请加入 · 其他成员的 Work 助手需由本人邀请</footer>
      </div>}
      </ConversationComposer><div className="room-caption"><span>{isDirect ? "仅参与者可见" : "@成员协作，@智能体参与工作"}</span><span className="room-caption-meta">{overLimit && <ComposerCharHint value={content} max={composerMax}/>}<span>Enter 发送 · Shift Enter 换行</span></span></div></div>
      <Failure error={send.error || download.error || retryWork.error || confirmProposal.error} /></div>
      {panel==="search" && <RoomSearch ws={workspace.id} id={id} close={()=>setPanel("")} openIssue={openIssue}
        onMessage={message=>{
          followLatest.current=false;
          if (message===scrollTo) locate("msg-"+message);
          else setParams(previous=>{const next=new URLSearchParams(previous);next.set("message",message);return next},{replace:true});
        }}/>}
      {panel==="work" && <SidePanel key={id} ws={workspace.id} kind="room" id={id}
        context={{ title: room.data.title, label: isDirect ? "成员私聊" : "群聊",
          links:room.data.linked_tasks.map(t=>({id:t.id,label:`${t.identifier || t.title} · ${t.status && taskStatus[t.status] || "查看任务"}`,open:()=>openIssue(t.id)})),
          pills:[`${isDirect ? "私聊" : "群聊"}：${room.data.title}`,`消息 ${allMessages.length} 条`,`关联任务 ${room.data.linked_tasks.length} 项（实时状态）`] }}
        onReply={fillReply}
        onDraftTask={lastMessage ? draftTask : undefined}
        close={()=>setPanel("")}/>}
      {management && <ConversationManagement settings={settings} close={()=>{setManagement("");setPanel("");}}>
        {settings && <>
          <ConversationInformation title={nextTitle} onTitleChange={setNextTitle} onSave={saveTitle} onCompositionChange={setComposingTitle} disabled={!canEdit} hint="邀请伙伴加入这段讨论" onCopy={copyLink}/>
          {copied&&<small role="status">{copied}</small>}
          <ConversationProject value={room.data.project_id||""} projects={projects.data?.projects||[]} disabled={!canEdit||projects.isPending||configure.isPending}
            onChange={project=>configure.mutate({project})} newProject={newProject} onNewProject={canEdit?setNewProject:undefined} onCreate={()=>configure.mutate({createProject:newProject.trim(),title:nextTitle})}/>
        </>}
        <section><h3><MemberIcon size={16}/>参与成员<small>{memberSummary}{!isDirect && " · 不设群主"}</small></h3>
          {!isDirect && <div className="room-history-notice"><strong>群成员与历史记录说明（不设群主）</strong><p>拉入新成员后，默认可查看本会话完整历史消息和附件。群内成员可自行退群；仅管理员或 24 小时内的邀请人可移出误拉成员。</p></div>}
          <div className="room-member-list">{(members.data || []).filter(m=>room.data.members.includes(m.user_id)).map(m=>{
            const display=presence[m.user_id]?.real_name?.trim() || memberPrimary(m) || m.email;
            const username=memberSecondary({...m, real_name: presence[m.user_id]?.real_name || m.real_name});
            return <div key={m.id}>
            <i className={"room-avatar"+(presence[m.user_id]?.online?" is-online":"")} data-tone={avatarTone(display)}>{display.slice(0,1)}</i>
            <span>{display}{m.user_id===user.id && "（你）"}<small>{presence[m.user_id]?.online?"在线 · ":""}协作成员{username?` · ${username}`:""}</small></span>
            {removable.has(m.user_id) && room.data.kind==="group" && m.user_id!==user.id && <button aria-label={"移除 "+display} onClick={()=>setRemoveTarget({id:m.user_id,name:display || "成员",agent:false})}><X size={14}/></button>}
          </div>;})}
          {workParticipants.map(host=><div key={"work:"+host.hostId}>
            <i className={"room-avatar"+(host.online?" is-online":"")}><img src={workAvatar} alt=""/></i>
            <span>{host.name}<small>{host.online?"在线 · ":""}智能体</small></span>
            {room.data.kind==="group" && (room.data.can_manage || host.hostId===user.id) && <button aria-label={"移除 "+host.name} onClick={()=>{
              if(host.hostId===user.id) leaveWork.mutate();
              else setRemoveTarget({id:host.id,name:host.name,agent:true,workHost:host.hostId});
            }}><X size={14}/></button>}
          </div>)}
          {joinedAgents.map(agent=><div key={agent.id}>
            <i className={"room-avatar"+(agent.online?" is-online":"")}><img src={workAvatar} alt=""/></i>
            <span>{memberAgentName(agent)}<small>{agent.online?"在线 · ":""}专职智能体{nicknames[agent.id]?` · 原名 ${agent.label || agent.name}`:""}</small></span>
            {room.data.kind==="group" && <>
              {canEdit && <button aria-label={"设置昵称 "+memberAgentName(agent)} title="设置昵称" onClick={()=>setNickEdit({id:agent.id,name:agent.label || agent.name,value:nicknames[agent.id] || agent.nickname || ""})}><Pencil size={14}/></button>}
              {removable.has(agent.id) && <button aria-label={"移除 "+memberAgentName(agent)} onClick={()=>setRemoveTarget({id:agent.id,name:memberAgentName(agent),agent:true})}><X size={14}/></button>}
            </>}
          </div>)}</div>
          {room.data.kind==="group" && <div className="room-setting-inline">
            <Picker label="邀请空间成员" value={invitee} onChange={setInvitee} options={[{value:"",label:"邀请空间成员"},...(members.data || []).filter(m=>!room.data.members.includes(m.user_id)).map(m=>({value:m.user_id,label:(presence[m.user_id]?.real_name?.trim() || memberPrimary(m))+" · "+m.email})),
              ...availableAgents.filter(agent=>!agent.builtin && !agent.joined).map(agent=>({value:"agent:"+agent.id,label:memberAgentName(agent)}))]}/>
            <Action disabled={!invitee || configure.isPending} onClick={addInvitee}>拉入</Action></div>}
          {room.data.kind==="group" && <>
            {ownWork && <button className="room-setting-action" disabled={bringWork.isPending || configure.isPending}
              onClick={()=>setConfirmInvite({names:"我的 Work 助手",accept:()=>bringWork.mutate()})}>
              <i className="room-avatar"><img src={workAvatar} alt=""/></i>带入我的 Work 助手<Plus size={14}/>
            </button>}
            {ownWorkHosted && <button className="room-setting-action" disabled={leaveWork.isPending || configure.isPending}
              onClick={()=>leaveWork.mutate()}>
              <i className="room-avatar"><img src={workAvatar} alt=""/></i>移除我的 Work 助手<X size={14}/>
            </button>}
            <p className="room-invite-hint">每位成员可以带入或移除自己的 Work 助手。加入会话后，所有人都可以 @ 它。</p>
            <button type="button" className="room-setting-action room-leave-action"
              disabled={room.data.members.length < 2 || leave.isPending || configure.isPending}
              title={room.data.members.length < 2 ? "群聊至少需保留一位成员" : undefined}
              onClick={()=>{leave.reset();setConfirmLeave(true)}}>自行退群（收回本群历史查看权并隐藏提醒）</button>
          </>}
          {nickEdit && <Modal title="设置智能体昵称" onClose={()=>setNickEdit(null)}>
            <p>仅在本会话中展示。原名：{nickEdit.name}</p>
            <label className="team-field">群昵称<input maxLength={40} value={nickEdit.value} onChange={e=>setNickEdit({...nickEdit,value:e.target.value})} placeholder="留空则恢复原名"/></label>
            <div className="team-actions"><Action disabled={saveNickname.isPending} onClick={()=>setNickEdit(null)}>取消</Action>
              <Action primary disabled={saveNickname.isPending} onClick={()=>saveNickname.mutate()}>保存</Action></div>
            <Failure error={saveNickname.error}/>
          </Modal>}
          {removeTarget && <Modal title="移除会话成员" onClose={()=>setRemoveTarget(null)}>
            <p>从本次会话移除「{removeTarget.name}」？</p>
            <div className="team-actions"><Action disabled={configure.isPending} onClick={()=>setRemoveTarget(null)}>取消</Action>
              <Action primary disabled={configure.isPending} onClick={()=>configure.mutate({remove:removeTarget})}>确认移除</Action></div>
            <Failure error={configure.error}/>
          </Modal>}
          <Failure error={configure.error || bringWork.error || leaveWork.error || projects.error || members.error || agents.error}/>
        </section>
        {settings && <section><h3><Link2 size={16}/>从此会话创建的任务</h3>
          {room.data.linked_tasks.map(t=><div key={t.id} className="room-setting-task-row">
            <a className="room-setting-task" href={`#/team/${workspace.slug}/issue/${t.id}`}>{t.identifier} {t.title}<ArrowUpRight size={13}/></a>
            {canEdit && t.manual && <button type="button" aria-label={"解除关联 "+t.title} title="解除关联" disabled={detachIssue.isPending} onClick={()=>detachIssue.mutate(t.id)}><X size={14}/></button>}
          </div>)}
          {canEdit && <button type="button" className="room-setting-action" onClick={()=>setLinkPicker(true)}>关联已有任务<Plus size={14}/></button>}
          <button type="button" className="room-setting-action" disabled={!lastMessage} onClick={summarizeDiscussion}>将讨论整理为任务<Plus size={14}/></button>
          <Failure error={detachIssue.error}/>
        </section>}
      </ConversationManagement>}
      {canEdit && linkPicker && <RoomIssuePicker room={id} linked={room.data.linked_tasks.map(task=>task.id)} onClose={()=>setLinkPicker(false)}/>}
      {confirmLeave && <Modal title="确认退出群聊" onClose={()=>{if(!leave.isPending)setConfirmLeave(false)}}>
        <p>退出「{room.data.title}」后，你将不再能查看群聊历史、附件或收到本群提醒。</p>

        <Failure error={leave.error}/>
        <div className="team-actions"><Action disabled={leave.isPending} onClick={()=>setConfirmLeave(false)}>取消</Action>
          <Action primary disabled={leave.isPending} onClick={()=>leave.mutate()}>确认退群</Action></div>
      </Modal>}
      {confirmInvite && <Modal title={isDirect ? "确认升级为群聊" : "确认拉入群聊"} onClose={()=>setConfirmInvite(null)}>
        <p>即将邀请 <strong>{confirmInvite.names}</strong> 加入「{room.data.title}」。新成员可以查看完整历史消息和附件。群内成员可自行退群；仅管理员或 24 小时内的邀请人可移出误拉成员。</p>
        <div className="team-actions"><Action onClick={()=>setConfirmInvite(null)}>取消</Action><Action primary onClick={()=>{setConfirmInvite(null);confirmInvite.accept()}}>确认邀请</Action></div>
      </Modal>}
      {task && <RoomTaskComposer message={task.msg} title={task.title} description={task.description} projectID={room.data.project_id}
        direct={room.data.kind === "direct"} onClose={() => setTask(null)} onCreated={(id, keepOpen) => {
          if (!keepOpen) { setTask(null); openIssue(id); }
        }}/>}
    </section>
  );
}
