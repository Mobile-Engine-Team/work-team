import {InviteCard} from "./invite-card";
import {privateMention,privateWorkMention} from "../team/private-mention";
import { hostedModelName } from "./hosted-model-picker";
import { readModelCatalog } from "./model-catalog-api";
import {useConversationMentions} from "./conversation-mentions";
import {useTeamPeople} from "./tasks";
import { memberOptionLabel, memberPrimary } from "./member-display";
import {mentionsWork,mentionRoute,mentionTargets,type MentionTarget} from "../workbench/mention-targets";
import {readAttachment} from "../workbench/composer-files";
import { ConversationHeader } from "./conversation-header";
import {prepareMentionAgents} from "./mention-runtime";
import {ConversationPeople,ConversationMemberList,ConversationManagement,ConversationInformation,ConversationProject} from "./conversation-people";
import { ConversationComposer, ConversationSendGlyph } from "./conversation-composer";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AtSign, Bot, ChevronRight, Copy, MessageCircle, CornerUpRight, Ellipsis, Folder, ListTodo, LockKeyhole, MessageSquare, Monitor, Package, Paperclip, Plus, Settings, Users, X } from "lucide-react";
import type { Attachment } from "@multica/core/types";
import { z } from "zod";
import workAvatar from "../../../../desktop/renderer/assets/ai-message-avatar.svg?inline";
import { request, IDSchema } from "../workbench/api";
import { useMessageAnchor } from "./locate-message";
import { UploadFiles } from "./task-files";
import { teamApi, teamServer, useTeam, useTeamQuery, useTeamAction } from "./client";
import { teamFetch } from "./request-transport";
import { TeamMarkdown } from "./markdown";
import {
  CollapsibleAnswer,
  ComposerCharHint,
  composerOverLimit,
  useComposerMaxChars,
} from "./collapsible-answer";
import { AvatarArtwork } from "./workspace-avatar";
import { SidePanel } from "./work-tools";
import {executionErrorMessage} from "./execution-error";
import { RoomSearch } from "./room-search";
import { Action, Failure, Field, Input, Modal, Textarea } from "./ui";
import { ComposerPromptCards, resolvePromptPhase, startersToPrompts } from "./composer-prompt-cards";

export function ChatEntry({ agent, title, compact }: { agent: string; title: string; compact?: boolean }) {
  const { workspace } = useTeam(), [, setParams] = useSearchParams();
  const start = useTeamAction(async () => {
    const session = await teamApi.createChatSession({ agent_id: agent, title }, workspace.slug);
    setParams({ view: "agent-chat", chat: session.id });
  });
  return <><Action size={compact ? "sm" : undefined} aria-label="发起对话" disabled={!agent || start.isPending} onClick={() => start.mutate()}>{compact ? <><MessageCircle size={15}/>对话</> : "发起对话"}</Action><Failure error={start.error}/></>;
}

export function AgentChat() {
  const { workspace, user } = useTeam(), [params] = useSearchParams();
  const id = params.get("chat") || "";
  const identity = `${workspace.id}:${user.id}:${id}`;
  return <PrivateChat key={identity} id={id} storageKey={`mw-agent-draft:${identity}`}/>;
}

function PrivateChat({id, storageKey}: {id: string; storageKey: string}) {
  const {workspace,user} = useTeam();
  const [params,setParams] = useSearchParams();
  const navigate = useNavigate();
  const openIssue = (issue: string) => navigate(`/team/${workspace.slug}/issue/${issue}`);
  const [groupReview,reviewGroup]=useState<{fingerprint:string;names:string}|null>(null);
  const [draft,setDraft] = useState(() => { try { return localStorage.getItem(storageKey) || ""; } catch { return ""; } });
  const saveDraft = (value: string) => {
    reviewGroup(null);setDraft(value);
    try { if (value) localStorage.setItem(storageKey,value); else localStorage.removeItem(storageKey); } catch { /* unavailable storage */ }
  };
  const key = useRef(crypto.randomUUID()), sending = useRef(false), tail = useRef(true);
  const scroll = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const pasteFiles = useRef<((files: File[]) => void) | null>(null);
  const [files,setFiles] = useState<Attachment[]>([]), [uploading,setUploading] = useState(false), [failedUpload,setFailedUpload] = useState(false);
  const changeFiles = useCallback((value: Attachment[]) => { reviewGroup(null);setFiles(value); key.current = crypto.randomUUID(); }, []);
  const [panel,setPanel] = useState<"search"|"settings"|"work"|"info"|"">(""), [jump,setJump] = useState(false);
  const [dialog,setDialog] = useState<"invite"|"task"|"delete"|"">(""), [delegate,setDelegate] = useState("");
  const [rename,setRename] = useState<string|null>(null), [newProject,setNewProject] = useState("");
  const [invite,setInvite] = useState<string[]>([]), [taskTitle,setTaskTitle] = useState(""), [taskBody,setTaskBody] = useState("");
  const [notice,setNotice] = useState("");
  const composerMax = useComposerMaxChars();
  const overLimit = composerOverLimit(draft, composerMax);
  const collaborators=useTeamPeople();
  const directory:MentionTarget[]=[
    ...(collaborators.members.data||[]).filter(m=>m.user_id!==user.id).map(m=>{
      const primary=memberPrimary(m)||m.email||m.name;
      return {
        kind:"member" as const,
        id:m.user_id,
        label:primary,
        aliases:[...new Set([m.name,m.email].filter(Boolean).filter(v=>v!==primary))],
      };
    }),
    ...(collaborators.agents.data||[]).filter(a=>!a.archived_at&&a.system_key!=="mobilework"&&collaborators.allowed(a)).map(a=>({kind:"agent" as const,id:a.id,label:a.name})),
    ...(collaborators.squads.data||[]).filter(collaborators.allowedSquad).map(s=>({kind:"squad" as const,id:s.id,label:s.name})),
  ];
  const mentions=useConversationMentions(input,draft,value=>{saveDraft(value);key.current=crypto.randomUUID();},[{kind:"agent",id:"work",label:"Work",aliases:["团队助手"]},...directory]);
  const client = useQueryClient();
  const session = useTeamQuery(["chat-session",user.id,id], () => teamApi.getChatSession(id), !!id);
  const current = session.isError ? undefined : session.data;
  const agentId = current?.agent_id;
  const agent = useTeamQuery(["chat-agent",agentId], () => teamApi.getAgent(agentId!), !!agentId);
  const agentName = agent.data?.name || "智能体";
  const selfName = memberPrimary(collaborators.members.data?.find(m=>m.user_id===user.id)) || user.name || "我";
  const owner = useTeamQuery(["members"], () => teamApi.listMembers(workspace.id), (panel === "info" || panel === "settings") && !!agent.data?.owner_id && agent.data.owner_id !== user.id);
  const runtimes = useTeamQuery(["runtimes"], () => teamApi.listRuntimes({workspace_id:workspace.id}), (panel === "info" || panel === "settings") && !!agent.data?.runtime_id);
  const runtime = runtimes.data?.find(row => row.id === agent.data?.runtime_id);
  const projects = useTeamQuery(["projects"], () => teamApi.listProjects(), !!current?.project_id || panel === "settings");
  const project = projects.data?.projects.find(project => project.id === current?.project_id);
  const people = useTeamQuery(["members"], () => teamApi.listMembers(workspace.id), dialog === "invite");
  const messages = useQuery({
    queryKey:["team",workspace.id,"agent-messages",user.id,id],
    queryFn:() => teamApi.listChatMessages(id), enabled:!!current,
    refetchInterval:2500,retry:false,
  });
  const rows = current && !messages.isError ? messages.data ?? [] : [];
  const target = params.get("message");
  const last = rows.at(-1)?.id;
  const lastReply = rows.filter(m => m.role === "assistant").at(-1)?.id;
  const scrollToLatest = () => { if(scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; tail.current = true; setJump(false); };
  useLayoutEffect(() => { if (tail.current && !target) scrollToLatest(); }, [last,target]);
  useMessageAnchor("agent-chat-message-",target,rows.some(message => message.id === target));
  useEffect(() => {
    if (!lastReply) return;
    void teamFetch(`${teamServer}/api/chat/sessions/${id}/read`,{method:"POST",headers:{"X-Workspace-ID":workspace.id}})
      .then(response => { if (response.ok) return client.invalidateQueries({queryKey:["team",workspace.id,"navigation",user.id]}); })
      .catch(() => {});
  },[workspace.id,user.id,id,lastReply,client]);
  const send = useTeamAction(async (confirmed?:string) => {
    if (sending.current || !current || current.status !== "active" || uploading || failedUpload || (!draft.trim() && !files.length) || overLimit) return;
    if (composerOverLimit(draft, composerMax)) throw Error(`消息超过 ${composerMax} 字上限，请删减后再发送`);
    sending.current = true;
    try {
      const targets=/(^|\s)@[^\s@]/u.test(draft)?mentionTargets(draft,directory):[];
      const includeWork=mentionsWork(draft);
      const route=mentionRoute(targets,draft);
      if(confirmed && route!=="group")throw Error("收件人已变化，请重新发送");
      if(includeWork || targets.some(t=>t.kind!=="agent"||t.id!==agentId)){
        const names=[...targets.map(t=>t.label),...(includeWork?["团队助手"]:[])].join("、");
        if(route==="group"){
          const fingerprint=JSON.stringify([draft,targets.map(t=>[t.kind,t.id]),files.map(f=>f.id),current.project_id]);
          if(confirmed!==fingerprint){reviewGroup({fingerprint,names});return;}
        }
        await prepareMentionAgents(workspace.id,user.id,targets);
        const attachments=await Promise.all(files.map(async f=>readAttachment(await teamApi.getAttachmentBlob(f.id),f.filename)));
        if (route !== "group") {
          const destination=route==="work"?await privateWorkMention(workspace.id,user.id,draft.trim(),attachments,current.project_id||"",key.current):await privateMention(workspace,targets[0],draft.trim(),attachments,current.project_id||"",key.current);
          saveDraft("");changeFiles([]);setParams(destination);return;
        }
        const agents=targets.filter(t=>t.kind==="agent").map(t=>t.id);
        const group=await request(workspace.id,"/rooms",IDSchema,{kind:"group",include_work:includeWork,title:names.slice(0,100),members:targets.filter(t=>t.kind==="member").map(t=>t.id),agent_ids:agents,squad_ids:targets.filter(t=>t.kind==="squad").map(t=>t.id),first_agent_id:targets.find(t=>t.kind==="agent")?.id,project_id:current.project_id||"",request_id:key.current,content:draft.trim(),files:attachments});
        saveDraft("");changeFiles([]);setParams({view:"rooms",room:group.id});return;
      }
      if(agentId) await prepareMentionAgents(workspace.id,user.id,[{kind:"agent",id:agentId}]);
      const response = await teamFetch(`${teamServer}/api/chat/sessions/${id}/messages`,{
        method:"POST",headers:{"X-Workspace-ID":workspace.id,"Content-Type":"application/json"},
        body:JSON.stringify({content:draft.trim() || files.map(f => f.filename).join("、"),request_id:key.current,attachment_ids:files.map(f => f.id)}),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "发送失败");
      const missing = files.filter(f => !data.attachment_ids?.includes(f.id));
      changeFiles(missing); saveDraft(""); tail.current = true;
      if (target) setParams({view:"agent-chat",chat:id},{replace:true});
      await messages.refetch();
      if (missing.length) throw Error("消息已提交，部分附件未关联，请重试附件。");
    } finally { sending.current = false; }
  });
  const configure = useTeamAction(async (action:
    {title:string}|{project_id:string|null}|{createProject:string}|{archived:boolean}|{pinned:boolean}|{delete:true}) => {
    if ("delete" in action) {
      await teamApi.deleteChatSession(id); saveDraft(""); setParams({view:"rooms"}); return;
    }
    const updated = "createProject" in action
      ? await teamApi.updateChatSession(id,{project_id:(await teamApi.createProject({title:action.createProject,lead_id:user.id,lead_type:"member"})).id})
      : "archived" in action ? await teamApi.setChatSessionArchived(id,action.archived)
      : "pinned" in action ? await teamApi.setChatSessionPinned(id,action.pinned)
      : await teamApi.updateChatSession(id,action);
    client.setQueryData(["team",workspace.id,"chat-session",user.id,id],updated);
    if ("title" in action) setRename(null);
    if ("createProject" in action) setNewProject("");
  });
  const share = useTeamAction(async () => {
    if (!current || !agentId) throw Error("会话不可用");
    const group = await request(workspace.id,"/rooms",IDSchema,{title:`与${agentName.slice(0,70)}讨论`,kind:"group",members:invite,agent_ids:[agentId],project_id:current.project_id || ""});
    setParams({view:"rooms",room:group.id});
  });
  const convert = useTeamAction(async () => {
    if (!current) throw Error("会话不可用");
    const issue = await request(workspace.id,`/agent-chat/${id}/task`,IDSchema,{title:taskTitle.trim(),description:taskBody,request_id:taskRequest.current});
    openIssue(issue.id);
  });
  const taskRequest = useRef(crypto.randomUUID());
  const linkedTasks = useTeamQuery(["agent-chat-tasks",user.id,id],() => request(workspace.id,`/agent-chat/${id}/tasks`,z.array(z.object({id:z.string(),title:z.string()}))),!!current && (panel === "settings" || panel === "search"));
  const openTask = () => {  setTaskTitle(""); setTaskBody(""); taskRequest.current=crypto.randomUUID(); convert.reset(); setDialog("task"); };
  const openInvite = () => {  setInvite([]); share.reset(); setDialog("invite"); };
  const openPanel = (next: typeof panel) => {  setDelegate(""); setPanel(panel === next ? "" : next); };
  const copy = async (value: string, success: string) => {
    try { await navigator.clipboard.writeText(value); setNotice(success); } catch { setNotice("复制失败，请重试"); }
  };
  const time = (value:string) => new Date(value).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"});
  const model = agent.data?.model || agent.data?.runtime_config?.model;
  const catalog = useTeamQuery(["model-catalog"],()=>readModelCatalog(workspace.id),typeof model==="string" && model.startsWith("team-model:"));
  const modelName = typeof model === "string" && model.trim() ? hostedModelName(catalog.data,model) : "默认模型";
  const runtimeName = !agent.data ? "运行环境" : agent.data.runtime_bound === false || !agent.data.runtime_id ? "未绑定运行环境" : agent.data.runtime_mode === "cloud" ? "云端工作区" : "本地运行环境";
  const status = agent.data?.status;
  const statusName = status ? {idle:"空闲",working:"执行中",blocked:"受阻",error:"异常",offline:"离线"}[status] : undefined;
  const ownerName = agent.data?.owner_id === user.id ? "我" : memberPrimary(owner.data?.find(member => member.user_id === agent.data?.owner_id));
  const disabled = !current || current.status !== "active" || send.isPending;
  const canSend = !disabled && !uploading && !failedUpload && !overLimit && !!(draft.trim() || files.length);
  const agentAvatar = <i className="agent-chat-avatar"><AvatarArtwork value={agent.data?.avatar_url} fallback={<img src={workAvatar} alt=""/>}/></i>;
  const selfAvatar = <i className="agent-chat-avatar agent-chat-self">{selfName.slice(0,1)}</i>;
  return <section className="v3-agent-chat">
    <div className="agent-chat-main">
      <ConversationHeader title={current?.title || "智能体对话"} badge="私聊" disabled={!current}
        panel={panel === "search" || panel === "work" ? panel : ""} onPanel={openPanel} actions={<>
          <ConversationPeople name={selfName} agent={agentName} open={panel==="settings"} disabled={!current} onClick={()=>openPanel("settings")}/>
          <button aria-label="会话设置" title="会话设置" aria-expanded={panel==="settings"} disabled={!current} onClick={()=>openPanel("settings")}><Settings size={17}/></button>
        </>}/>
      <div ref={scroll} className="agent-chat-scroll" onScroll={()=>{const el=scroll.current!;tail.current=el.scrollHeight-el.clientHeight-el.scrollTop<90;setJump(!tail.current);}}>
        <Failure error={session.error || messages.error || agent.error}/>
        {current && messages.data?.length===0 && <div className="agent-chat-empty">{agentAvatar}<h2>与 {agentName} 开始对话</h2><p>发送消息开始讨论，也可以邀请成员一起协作。</p></div>}
        {rows.map(m => <article key={m.id} id={`agent-chat-message-${m.id}`} className={`v3-chat-message${m.role==="user" ? " agent-chat-mine" : ""}`}>
          <header>{m.role==="assistant" && agentAvatar}<strong>{m.role==="user" ? selfName : agentName}</strong>{m.role==="assistant" && <span className="room-kind">智能体</span>}<time dateTime={m.created_at}>{time(m.created_at)}</time></header>
          <div className="agent-chat-text">{m.role==="assistant" && !m.failure_reason
              ? <CollapsibleAnswer content={m.content} images={false}/>
              : <TeamMarkdown content={m.failure_reason ? executionErrorMessage(m.content) : m.content} images={false}/>}
            {m.attachments?.map(f => <Action key={f.id} onClick={()=>setParams({view:"files",file:f.id})}><Paperclip size={13}/>{f.filename}</Action>)}
            {m.failure_reason && <p role="alert">{m.failure_reason}</p>}
          </div>
          {m.role==="assistant" && m.content && <button className="agent-chat-copy" aria-label="复制回复" title="复制回复" onClick={()=>void copy(m.content,"已复制回复")}><Copy size={14}/></button>}
        </article>)}
      </div>
      <div className="agent-chat-composer-wrap">
        {jump && <button className="agent-chat-jump" onClick={()=>{if(target)setParams({view:"agent-chat",chat:id},{replace:true});scrollToLatest();}}>回到底部</button>}
          {current && (
            <ComposerPromptCards
              variant="agent"
              phase={resolvePromptPhase(rows.length > 0, !!draft.trim())}
              draft={draft}
              disabled={disabled}
              prompts={startersToPrompts(agent.data?.conversation_starters)}
              onPick={(prompt)=>{saveDraft(prompt);key.current=crypto.randomUUID();input.current?.focus();}}
            />
          )}
          {groupReview&&<InviteCard mode="create" names={groupReview.names} pending={send.isPending} blocked={!canSend}
            onCancel={()=>{reviewGroup(null);send.reset();input.current?.focus()}}
            onNew={()=>send.mutate(groupReview.fingerprint)} onConfirm={()=>send.mutate(groupReview.fingerprint)}>
            <p>只发送当前草稿及所选附件，不分享原私聊历史。</p>
          </InviteCard>}
          <ConversationComposer className="agent-chat-input">
            <textarea ref={input} aria-label="会话消息" placeholder={current?.status==="archived" ? "会话已归档" : `向 ${agentName} 发送消息…`} disabled={disabled} value={draft}
              onChange={event=>{saveDraft(event.target.value);key.current=crypto.randomUUID();mentions.read(event.currentTarget);}}
              onPaste={event=>{
                const pasted=Array.from(event.clipboardData?.files||[]).filter(f=>f.type.startsWith("image/"));
                if(!pasted.length||disabled)return;
                event.preventDefault();
                pasteFiles.current?.(pasted);
              }}
              onKeyDown={event=>{if(mentions.keyboard(event))return;if(event.key==="Enter" && !event.shiftKey && !event.nativeEvent.isComposing){event.preventDefault();if(canSend)send.mutate(undefined);}}}/>
            <UploadFiles chatSessionId={id} files={files} onChange={changeFiles} disabled={disabled} onPendingChange={setUploading} onFailureChange={setFailedUpload} buttonLabel="添加附件" buttonIcon={<Plus size={18}/> } pasteRef={pasteFiles}>
              <button type="button" className="mw-composer-action" aria-label="提及成员" onClick={()=>mentions.show("member")}><AtSign size={16}/>成员</button>
              <button type="button" className="mw-composer-action" aria-label="智能体" onClick={()=>mentions.show("agent")}><Bot size={16}/>智能体</button>
              <button type="button" className="mw-composer-action" onClick={openTask}><ListTodo size={15}/>转为任务</button>
              <button className="agent-chat-send" aria-label="发送消息" disabled={!canSend} onClick={()=>send.mutate(undefined)}><ConversationSendGlyph/></button>
            </UploadFiles>
            {mentions.menu}
            <Failure error={send.error}/>
          </ConversationComposer>

        <div className="agent-chat-caption"><span>正在与 {agentName} 对话</span><span className="agent-chat-caption-meta"><ComposerCharHint value={draft} max={composerMax}/><span>Enter 发送 · Shift Enter 换行</span></span></div>
      </div>
    </div>
    {panel==="work" && current && <SidePanel key={delegate} ws={workspace.id} kind="agent-chat" id={id} firstPrompt={delegate}
      onReply={text=>{saveDraft(draft.trim()?`${draft}\n${text}`:text);requestAnimationFrame(()=>input.current?.focus())}}
      context={{ title: agentName || current.title || "智能体会话" }}
      close={()=>openPanel("")}/>}
    {panel==="search" && current && <RoomSearch ws={workspace.id} id={id} close={()=>setPanel("")} openIssue={openIssue}
      privateMessages={[
        ...rows.filter(m=>m.content).map(m=>({id:m.id,title:m.content,kind:"message" as const})).reverse(),
        ...(linkedTasks.data ?? []).map(task=>({id:task.id,title:task.title,kind:"issue" as const})),
      ]}
      onMessage={message=>{tail.current=false;setParams({view:"agent-chat",chat:id,message},{replace:true});}}/>}
    {panel==="settings" && current && <ConversationManagement settings className="agent-chat-settings" close={()=>openPanel("")}>
      <ConversationInformation title={rename??current.title} onTitleChange={setRename} disabled={configure.isPending}
        onSave={()=>{if(rename?.trim()&&rename.trim()!==current.title&&!configure.isPending)configure.mutate({title:rename.trim()});}}
        hint="仅你可以打开私聊" onCopy={()=>void copy(location.href,"已复制会话链接")}/>
      <ConversationProject value={current.project_id||""} projects={projects.data?.projects||[]} disabled={projects.isPending||projects.isError||configure.isPending}
        onChange={project_id=>configure.mutate({project_id:project_id||null})} newProject={newProject} onNewProject={setNewProject} onCreate={()=>configure.mutate({createProject:newProject.trim()})}/>
      <ConversationMemberList name={selfName} agent={agentName}><button type="button" className="room-setting-action" onClick={openInvite}>邀请成员<Plus size={14}/></button></ConversationMemberList>
      <section><h3><ListTodo size={16}/>从此会话创建的任务</h3>{linkedTasks.data?.map(task=><button type="button" className="room-setting-task" key={task.id} onClick={()=>openIssue(task.id)}>{task.title}</button>)}<button type="button" className="room-setting-action" onClick={openTask}>将讨论整理为任务<Plus size={14}/></button></section>
      <section className="agent-chat-manage"><Action disabled={configure.isPending} onClick={()=>configure.mutate({pinned:!current.pinned})}>{current.pinned?"取消置顶":"置顶会话"}</Action><Action disabled={configure.isPending} onClick={()=>configure.mutate({archived:current.status!=="archived"})}>{current.status==="archived"?"恢复会话":"归档会话"}</Action><Action onClick={()=>{configure.reset();setDialog("delete");}}>删除会话</Action></section>
      <details className="mw-conversation-config"><summary>智能体配置</summary>        <section><h3>基础信息</h3><dl>
          <dt>状态</dt><dd>{statusName || "—"}</dd><dt>所有者</dt><dd>{ownerName || "—"}</dd>
          <dt>模型</dt><dd>{modelName}</dd><dt>运行时</dt><dd>{runtime?.custom_name || runtime?.name || runtimeName}</dd>
          {runtime?.provider && <><dt>Harness</dt><dd>{runtime.provider}</dd></>}
        </dl></section>
        <section><h3>技能</h3><div className="agent-chat-skills">{agent.data?.skills?.filter(skill=>skill.enabled!==false).map(skill=><span key={skill.id} title={skill.description}>{skill.name}</span>)}
          {agent.data && !agent.data.skills?.some(skill=>skill.enabled!==false) && <small>未配置技能</small>}</div></section>
</details>
      <Failure error={configure.error || projects.error || linkedTasks.error}/>
    </ConversationManagement>}
    <span className="agent-chat-feedback" role="status">{notice}</span>
    {dialog==="invite" && <Modal title="邀请成员" onClose={()=>setDialog("")}><p>将和所选成员及 {agentName} 新建群聊。不会分享当前私聊的消息、标题或附件。</p><div className="agent-chat-invite-list">{people.data?.filter(m=>m.user_id!==user.id).map(m=><label className="team-setting-row" key={m.id}><input type="checkbox" checked={invite.includes(m.user_id)} onChange={event=>setInvite(event.target.checked?[...invite,m.user_id]:invite.filter(uid=>uid!==m.user_id))}/>{memberOptionLabel(m)} · {m.email}</label>)}{people.data && !people.data.some(m=>m.user_id!==user.id) && <p>没有可邀请的团队成员。</p>}</div><Failure error={share.error || people.error}/><div className="team-actions"><Action disabled={share.isPending} onClick={()=>setDialog("")}>取消</Action><Action primary disabled={!invite.length || share.isPending} onClick={()=>share.mutate()}>创建群聊</Action></div></Modal>}
    {dialog==="task" && <Modal title="转为任务" onClose={()=>setDialog("")}>
      <Field label="任务标题"><Input value={taskTitle} maxLength={200} onChange={event=>{setTaskTitle(event.target.value);taskRequest.current=crypto.randomUUID();}}/></Field>
      <Field label="任务描述"><Textarea value={taskBody} onChange={event=>{setTaskBody(event.target.value);taskRequest.current=crypto.randomUUID();}}/></Field><p>团队成员可以看到你填写的标题和描述，但看不到来源私聊或原始附件。</p><Failure error={convert.error}/><div className="team-actions"><Action disabled={convert.isPending} onClick={()=>setDialog("")}>取消</Action><Action primary disabled={!taskTitle.trim() || convert.isPending} onClick={()=>convert.mutate()}>创建任务</Action></div>
    </Modal>}
    {dialog==="delete" && <Modal title="删除会话" onClose={()=>setDialog("")}><p>将永久删除此私聊及其消息。已经创建的任务不会删除。</p><Failure error={configure.error}/><div className="team-actions"><Action disabled={configure.isPending} onClick={()=>setDialog("")}>取消</Action><Action primary disabled={configure.isPending} onClick={()=>configure.mutate({delete:true})}>确认删除</Action></div></Modal>}
  </section>;
}
