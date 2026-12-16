import { TeamMarkdown } from "./markdown";
import { ChevronDown, Plus, Sparkles, X, Send } from "../icons";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { z } from "zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Trash2, ArrowDown, ArrowUp, ArrowUpRight, Bot, Cloud, CornerDownLeft, FileText, SlidersHorizontal, Folder, Layers, Lightbulb, ListTodo, Lock, MessageSquare, MessageSquareText, MessagesSquare, Paperclip, Search, ShieldAlert, UserRound } from "lucide-react";
import { readAttachment } from "../workbench/composer-files";
import { AnswerMarkdown } from "../workbench/answer-markdown";
import { request, ResultSchema, type Result, type Evidence } from "../workbench/api";
import { DynamicView } from "../workbench/dynamic-view";
import { evidenceDestination } from "../workbench/evidence-presentation";
import { useQueryClient } from "@tanstack/react-query";
import {
  teamApi,
  useTeam,
  useTeamAction,
  useTeamQuery,
} from "./client";
import { memberPrimary, memberSearchText, memberSecondary } from "./member-display";
import { Action, Empty, Failure, Modal, Textarea } from "./ui";
import {
  fillLeftComment,
  fillLeftComposer,
  sidechatSuggestions,
  type SidechatAction,
  type SidechatActionId,
} from "./sidechat-actions";

const sideSourceSchema = z.array(z.object({id:z.string(),title:z.string()})).nullish();
const sourceRoomSchema = z.array(z.object({id:z.string(),title:z.string(),kind:z.string()}));
const configPrompts = [
  "帮我优化这个智能体的指令规范与验收边界",
  "结合群聊对齐结论优化指令与验收边界",
] as const;

type SideMessage = {
  createdAt?:string;
  q: string;
  a: string;
  files: File[];
  pending?: boolean;
  result?: Result;
  draft?: string;
  actions?: SidechatAction[];
  executed?: SidechatActionId[];
  sources?: z.infer<typeof sideSourceSchema>;
};

export function SidePanel({
  ws,
  firstPrompt="",
  handoff,
  embedded=false,
  issue,
  taskContext,
  context,
  kind,
  id,
  close,
  blueprintStatus,
  onDraftBlueprint,
  onDraftTask,
  onReply,
  configDraft,
}: {
  ws: string;
  firstPrompt?:string;
  handoff?: { text: string };
  embedded?:boolean;
  issue?: { identifier: string; title: string };
  taskContext?: { projectId?: string; projectTitle?: string; hasBackground: boolean; deliveries?:number };
  context?: { links?:{id:string;label:string;open:()=>void}[]; label?: string; title: string; detail?: string; pills?:string[] };
  kind: string;
  id: string;
  close: () => void;
  onDraftTask?: (draft:string)=>void;
  onReply?: (draft:string)=>void;
  blueprintStatus?:string;
  onDraftBlueprint?: (prompt:string) => void;
  configDraft?: (draft:string) => void;
}) {
  const queryClient = useQueryClient();
  const {workspace,user} = useTeam();
  const navigate = useNavigate();
  const openEvidence=(e:Evidence)=>{
    const destination=evidenceDestination(e);
    if(destination==="issue" && e.issueId) navigate(`/team/${workspace.slug}/issue/${e.issueId}`);
    else if((destination==="project" || destination==="topic") && e.projectId) navigate(`/team/${workspace.slug}?view=projects&project=${encodeURIComponent(e.projectId)}`);
  };
  const seeded=useRef(false), lastHandoff=useRef<{text:string}>(undefined), upload=useRef<HTMLInputElement>(null), history=useRef<HTMLDivElement>(null);
  const [files,setFiles]=useState<File[]>([]);
  const [fileError,setFileError]=useState("");
  const [toast,setToast]=useState("");
  const config = !!configDraft;
  const blueprint = kind === "blueprint";
  const focusLabel = context?.label ?? (issue ? "任务" : blueprint ? "施工蓝图"
    : kind.startsWith("squad-") ? "小队配置" : config ? "智能体配置"
    : kind === "room" ? "群聊" : kind === "agent-chat" ? "智能体私聊" : "Work 私聊");
  const group = kind==="room" && context?.label==="群聊";
  const suffix=group ? " · 群聊伴随助手" : blueprint ? " · 蓝图规划" : "";
  const pills=issue ? [`当前任务 ${issue.identifier}`,taskContext?.hasBackground && "立项背景摘要",taskContext?.deliveries!==undefined && `交付物 ${taskContext.deliveries} 份`,taskContext?.projectTitle && `项目：${taskContext.projectTitle}`].filter(Boolean) : context?.pills || [context?.detail].filter(Boolean);
  const focusTitle = issue ? `${issue.identifier} ${issue.title}` : (context?.title || focusLabel)+suffix;
  const FocusIcon = issue ? FileText : blueprint || config ? SlidersHorizontal : MessageSquareText;
  const canCiteRoom = config || blueprint || kind === "issue" || kind === "archived-issue" || kind === "room";
  const [showTools,setShowTools]=useState(false);
  const [chooseRoom, setChooseRoom] = useState(false);
  const [roomId, setRoomId] = useState("");
  const rooms = useTeamQuery(["side-work-source-rooms",user.id],()=>request(ws,"/rooms",sourceRoomSchema),canCiteRoom && chooseRoom);
  const chatKind = kind || "room";
  const suggestions = sidechatSuggestions(kind==="room" && !group ? "direct" : chatKind);
  const pickFiles=(added: File[])=>{
    if(files.length+added.length>4) {setFileError("每条消息最多四个附件");return;}
    if(added.some(file=>file.size>3*1024*1024)) {setFileError("单个附件不能超过 3 MB");return;}
    setFileError("");setFiles(previous=>[...previous,...added]);
  };
  const download=(file:File)=>{
    const link=document.createElement("a");
    link.href=URL.createObjectURL(file);link.download=file.name;link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  const [prompt, setPrompt] = useState(""),
    [messages, setMessages] = useState<SideMessage[]>([]);
  const path = "/side-work?" + new URLSearchParams({kind,id});
  const recordKey = ["team",ws,user.id,"side-work",kind,id];
  const saved = useQuery({
    queryKey:recordKey,
    queryFn:()=>request(ws,path,z.array(z.object({createdAt:z.string().optional(),question:z.string(),answer:z.string(),result:ResultSchema.nullish(),privateSources:sideSourceSchema}))),
    gcTime:0,
    refetchOnWindowFocus:false,
  });
  const clearHistory=useMutation({mutationFn:async()=>{
    await request(ws,path,z.object({cleared:z.literal(true)}),undefined,"DELETE");
    await queryClient.cancelQueries({queryKey:recordKey});
    queryClient.setQueryData(recordKey,[]);
    setMessages([]);setConfirmation(undefined);
    setToast("已清空你在当前对象的伴随助手对话记录。");
  }});
  const [confirmation,setConfirmation] = useState<{index:number;action:SidechatActionId;draft:string;sources?:z.infer<typeof sideSourceSchema>}>();
  const turnTime=(value?:string)=>value && <time dateTime={value}>{new Date(value).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",hour12:false})}</time>;
  const activeRequest=useRef<AbortController | null>(null);
  useEffect(()=>()=>{activeRequest.current?.abort();},[]);
  useEffect(()=>{ if(!toast) return; const t=setTimeout(()=>setToast(""),3200); return ()=>clearTimeout(t); },[toast]);
  const markExecuted=(index:number,action:SidechatActionId)=>setMessages(rows=>rows.map((row,i)=>
    i===index ? {...row,executed:[...row.executed||[],action]} : row));
  const runAction=(action: SidechatActionId, payload?: { draft?: string })=>{
    if (action==="draft-task" && payload?.draft) {onDraftTask?.(payload.draft);setToast("已在主对话区准备任务草稿。");return;}
    if (action==="draft-blueprint" && payload?.draft) return onDraftBlueprint?.(payload.draft);
    if (action === "fill-config" && payload?.draft) {
      configDraft?.(payload.draft);
      return;
    }
    if (action === "fill-comment" && payload?.draft) {
      fillLeftComment(payload.draft);
      setToast("已填入左侧评论框，核对修改后再发送");
      return;
    }
    if (action === "fill-reply" && payload?.draft) {
      (onReply ?? fillLeftComposer)(payload.draft);
      setToast("已填入左侧输入框，核对修改后再发送");
    }
  };
  const turnActions = (question:string,answer:string,result?:Result) => {
    const full = (result?.markdown || answer).trim();
    const draft = full.split(/(?:^|\n)【回复草稿】\s*/u).at(-1)?.trim() || full;
    const actions:SidechatAction[]=[];
    if(draft && config) actions.push({id:"fill-config",label:"填入配置草稿"});
    else if(draft && chatKind==="issue" && /回复|评论|发言|回帖|回填|起草|留言/.test(question)) actions.push({id:"fill-comment",label:"填入评论回复框"});
    else if(draft && (onReply || chatKind==="room")) actions.push({id:"fill-reply",label:group ? "填入群聊输入框" : "填入左侧输入框"});
    if(draft && onDraftTask) actions.push({id:"draft-task",label:"草拟为新任务"});

    return {draft,actions};
  };
  useEffect(()=>{
    if (!saved.data || messages.length) return;
    setMessages(saved.data.map(turn=>({
      createdAt:turn.createdAt,q:turn.question,a:turn.answer,files:[],result:turn.result ?? undefined,sources:turn.privateSources,
      ...turnActions(turn.question,turn.answer,turn.result ?? undefined),
    })));
  },[saved.data]);

  const send = useMutation({mutationFn:async (seed?:string) => {
    if(clearHistory.isPending || activeRequest.current || !saved.isSuccess || (chooseRoom && !roomId))return;
    const controller=new AbortController();activeRequest.current=controller;
    const submitted=seed ?? prompt;
    if(blueprint && onDraftBlueprint && !files.length && !roomId && /(?:生成|拆成|拆解|制定|规划).*(?:蓝图|节点|阶段)/.test(submitted) && !/(?:检查|是否|不要|风险|如何)/.test(submitted)){
      activeRequest.current=null;
      onDraftBlueprint(submitted.trim());setPrompt("");return;
    }
    const pendingFiles=[...files];
    const question=submitted.trim() || pendingFiles.map(file=>file.name).join("、");
    try {
      setMessages((previous) => [...previous, { q: question, a: "", files: pendingFiles, pending: true }]);
      const inputs=await Promise.all(pendingFiles.map(file=>readAttachment(file,file.name)));
      if(controller.signal.aborted)return;
      const response = await request(ws,"/side-work",z.object({answer:z.string(),result:ResultSchema.optional(),privateSources:sideSourceSchema}),
        {kind,id,prompt:submitted,project_id:taskContext?.projectId,files:inputs,persist:true,source_room_id:roomId},"POST",controller.signal);
      const answer=response.answer;
      const result=response.result;
      const {draft,actions} = turnActions(question,answer,result);
      void queryClient.invalidateQueries({predicate:query=>query.queryKey.includes(ws)});

      if(controller.signal.aborted)return;
      setPrompt("");setFiles([]);setFileError("");setRoomId("");setChooseRoom(false);
      setMessages((previous) => {
        const next = [...previous];
        let last = -1;
        for (let i = next.length - 1; i >= 0; i--) if (next[i].pending && next[i].q === question) { last = i; break; }
        const row = { createdAt:new Date().toISOString(), q: question, a: answer, files: pendingFiles, draft, actions, result, sources:response.privateSources };
        if (last >= 0) next[last] = row;
        else next.push(row);
        return next;
      });
    } catch (error) {
      if(controller.signal.aborted)return;
      setMessages((previous) => {
        const next = [...previous];
        let last = -1;
        for (let i = next.length - 1; i >= 0; i--) if (next[i].pending && next[i].q === question) { last = i; break; }
        if (last >= 0) next.splice(last,1);
        return next;
      });
      throw error;
    } finally {if(activeRequest.current===controller)activeRequest.current=null;}
  }});
  useEffect(()=>{if(saved.isSuccess && firstPrompt && !seeded.current){seeded.current=true;send.mutate(firstPrompt)}},[firstPrompt,send.mutate,saved.isSuccess]);
  useEffect(()=>{
    if (!saved.isSuccess || !handoff || lastHandoff.current === handoff || send.isPending) return;
    lastHandoff.current=handoff;
    if (handoff.text) {setPrompt(handoff.text);send.mutate(handoff.text);}
  },[handoff,send.isPending,send.mutate,saved.isSuccess]);
  useEffect(()=>{history.current?.scrollTo({top:history.current.scrollHeight});},[messages.length, toast]);
  return (
    <aside className={"v3-side-chat "+(embedded?"v3-side-chat-embedded":"v4-config-sidechat")} role={embedded?undefined:"dialog"} aria-label="伴随助手" onKeyDown={e=>{if(e.key==="Escape" && !e.defaultPrevented){e.stopPropagation();close();}}}>
      <header className="v3-side-chat-header">
        {!embedded ? <div className="v4-config-sidechat-title">
          <span><Cloud size={13}/> AI 伴随助手 · 仅你可见</span>
          <h3 title={focusTitle}>{focusTitle}</h3>
          <p>仅对当前登录的你本人可见 · 关闭或刷新后记录自动保留 · 不混入左侧最近会话</p>
        </div> : <h3><Sparkles size={15} aria-hidden="true"/>伴随助手</h3>}
        <div className="v3-side-chat-header-actions">

          {!embedded && <button type="button" title="清空当前对话" aria-label="清空当前对话" disabled={send.isPending || clearHistory.isPending || !messages.length} onClick={()=>clearHistory.mutate()}><Trash2 size={15}/></button>}
          <button type="button" aria-label="关闭伴随助手" onClick={close}><X size={17}/></button>
        </div>
      </header>
      {!embedded && <div className="v4-config-sidechat-focus">
        <strong title={focusTitle}><FocusIcon size={13}/>当前焦点：{focusLabel}{issue ? ` ${issue.identifier}` : (group || blueprint) && ` · ${context?.title}`}</strong>
        <span><Lock size={11}/>仅 {user.name} 可见</span>
        {!!pills.length && <div>{pills.map(label=><small key={String(label)}>{label}</small>)}</div>}
      </div>}
      <div className="v3-side-messages" ref={history} aria-live="polite">
        {saved.isPending && <p role="status">正在读取私人对话…</p>}
        <Failure error={clearHistory.error}/>
        <Failure error={saved.error} retry={()=>void saved.refetch()}/>
      {blueprintStatus && <div className="v3-side-answer" role="status">{blueprintStatus}</div>}
      {!blueprintStatus && saved.isSuccess && !messages.length && !saved.data?.length && <div className="v4-config-sidechat-empty">
        <Layers size={22}/>
        <strong>已就绪，围绕当前对象随时提问</strong>
        <p>你在本页与助手的交流仅自己可见，关闭或刷新后记录自动保留；助手只给建议，由你一键确认回写。</p>
        {!blueprint && !config && suggestions.map(({label,prompt})=><button key={label} type="button"
          disabled={send.isPending || (chooseRoom && !roomId)} onClick={()=>send.mutate(prompt)}>
          {label}<CornerDownLeft size={14}/>
        </button>)}
        {blueprint && <>
          {onDraftBlueprint && <button type="button" disabled={send.isPending} onClick={()=>onDraftBlueprint(`帮我把${context?.title}拆成项目施工蓝图，排好先后依赖和交付要求`)}>
            帮我把{context?.title}拆成项目施工蓝图，排好先后依赖和交付要求<CornerDownLeft size={14}/></button>}
          <button type="button" disabled={send.isPending} onClick={()=>send.mutate("检查当前蓝图是否存在缺件锁定风险")}>
            检查当前蓝图是否存在缺件锁定风险<CornerDownLeft size={14}/></button>
        </>}
        {config && configPrompts.map((value,index)=><button key={value} type="button" disabled={send.isPending} onClick={()=>{
          if (index === 0) send.mutate(value);
          else { setPrompt(value); setChooseRoom(true); }
        }}>{value}<CornerDownLeft size={14}/></button>)}
      </div>}
      {messages.map((m, i) => (
        <article key={i}>
          <div className="v3-side-turn v3-side-turn-user">
            <small>{user.name}{turnTime(m.createdAt)}</small>
            <div className="v3-side-question"><TeamMarkdown content={m.q} images={false}/></div>
          </div>
          {m.files.map((file,index)=><button className="v3-side-file" key={index} onClick={()=>download(file)}><Paperclip size={13}/>{file.name}</button>)}
          {m.pending ? (
            <p className="wb-progress" role="status">
              <span className="wb-progress-live">
                <span className="wb-building-dot" aria-hidden="true" />
                <span className="wb-progress-label">正在整理答复…</span>
              </span>
            </p>
          ) : (
            <div className="v3-side-turn v3-side-turn-assistant">
              <div className="v3-side-answer"><div><strong>团队助手{turnTime(m.createdAt)}</strong>{m.result?.dynamic?.plan ? <DynamicView result={m.result} onEvidence={openEvidence} onEntity={openEvidence} onFollowUp={text=>send.mutate(text)}/> : <AnswerMarkdown content={m.result?.markdown || m.a}/>}

                {blueprint && <small>当前蓝图 · {context?.pills?.find(pill=>pill.startsWith("蓝图节点"))?.replace("蓝图节点 ","")}节点</small>}
                {!!context?.links?.length && <div className="side-related-links">{context.links.filter(link=>{
                  if(chatKind!=="issue") return true;
                  const floor=link.label.match(/(\d+)楼/)?.[1];
                  return floor && new RegExp(`(?:^|[^0-9])${floor}\\s*楼`).test(m.a);
                }).map(link=><button key={link.id} type="button" onClick={link.open}>{link.label}</button>)}</div>}
                {!!m.actions?.length && <div className="v3-side-action-row">
                  {m.actions.map(action=>(
                    <button key={action.id} type="button" className="v3-side-action"
                      onClick={()=>{
                        if (!m.draft) return;
                        if(config || m.sources?.length) setConfirmation({index:i,action:action.id,draft:m.draft,sources:m.sources});
                        else {
                          runAction(action.id,{draft:m.draft});
                          markExecuted(i,action.id);
                        }
                      }}>
                      {m.executed?.includes(action.id) && "已执行："}{action.label}
                    </button>
                  ))}
                </div>}
              </div></div>
            </div>
          )}
        </article>
      ))}
      </div>
      {confirmation && <Modal title="确认回填内容" onClose={()=>setConfirmation(undefined)}>
        <p>来源为此对象的私密 Work 对话{config ? "。保存配置后，有权访问该配置的成员可以阅读。" : "。发送后，目标会话或任务的成员可以阅读。"}</p>
        {!!confirmation.sources?.length && <p className="v4-config-private-source"><Lock size={14}/>
          <strong>引用私密群聊：{confirmation.sources.map(source=>source.title).join("、")}</strong>
          请核对并保留可公开的内容。
        </p>}
        <Textarea aria-label="可公开内容" value={confirmation.draft}
          onChange={event=>setConfirmation({...confirmation,draft:event.target.value})}/>
        <div className="team-actions">
          <Action onClick={()=>setConfirmation(undefined)}>取消</Action>
          <Action primary disabled={!confirmation.draft.trim()} onClick={()=>{
            markExecuted(confirmation.index,confirmation.action);
            runAction(confirmation.action,{draft:confirmation.draft});
            setConfirmation(undefined);
          }}>确认填入草稿</Action>
        </div>
      </Modal>}
      {toast && <div className="v3-side-toast" role="status">{toast}</div>}
      <div className="v3-side-input">
        {!embedded && <button className="side-tool-toggle" type="button" aria-label="附件与引用" title="附件与引用" aria-expanded={showTools} onClick={()=>setShowTools(!showTools)}><Plus size={15}/></button>}
        {canCiteRoom && chooseRoom && <label className="v4-config-room-choice">引用群聊资料
          <select aria-label="引用群聊资料" value={roomId} disabled={send.isPending} onChange={event=>setRoomId(event.target.value)}>
            <option value="">选择本人已加入的群聊</option>
            {rooms.data?.filter(room=>room.kind==="group").map(room=><option key={room.id} value={room.id}>{room.title}</option>)}
          </select>
          <button type="button" disabled={send.isPending} onClick={()=>{setRoomId("");setChooseRoom(false);}}>取消引用</button>
        </label>}

        <div className="v3-side-composer">
          {files.length>0 && <div className="v3-side-files">{files.map((file,index)=>
            <button key={index} className="v3-side-file" disabled={send.isPending} aria-label={"移除 "+file.name}
              onClick={()=>{setFiles(previous=>previous.filter((_,i)=>i!==index));setFileError("");}}><Paperclip size={13}/>{file.name}<X size={12}/></button>)}</div>}
          <textarea aria-label="伴随助手消息" value={prompt} disabled={send.isPending} rows={1}
            placeholder="向团队助手提问（仅你可见）…" maxLength={8000}
            onChange={e=>setPrompt(e.target.value)}
            onKeyDown={e=>{
              if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing){
                e.preventDefault(); if((prompt.trim()||files.length) && saved.isSuccess && !send.isPending) send.mutate(undefined);
              }
            }}/>
          <div className="v3-side-actions">
            <input type="file" ref={upload} multiple hidden aria-label="选择临时附件"
              onChange={e=>{pickFiles(Array.from(e.target.files||[]));e.target.value="";}}/>
            {(showTools || embedded) && <button type="button" aria-label="添加附件" disabled={send.isPending} onClick={()=>upload.current?.click()}><Plus size={18}/></button>}
            {(showTools || embedded) && canCiteRoom && !chooseRoom && <button type="button" aria-label="引用群聊资料" title="引用群聊资料"
              disabled={send.isPending} onClick={()=>setChooseRoom(true)}><MessageSquareText size={16}/></button>}
            <button className="v3-side-send" aria-label="发送" disabled={(!prompt.trim()&&!files.length)||!saved.isSuccess||send.isPending||(chooseRoom&&!roomId)} onClick={()=>send.mutate(undefined)}><Send size={16}/></button>
          </div>
        </div>
        {fileError && <p role="alert">{fileError}</p>}
        <Failure error={send.error || rooms.error} />
      </div>
    </aside>
  );
}
const workspaceSearchKinds = ["全部", "会话", "聊天记录", "成员", "智能体", "智能体小队", "任务", "项目"] as const;
type WorkspaceSearchKind = (typeof workspaceSearchKinds)[number];
type WorkspaceSearchItem = {
  key: string;
  kind: Exclude<WorkspaceSearchKind, "全部">;
  label: string;
  detail: string;
  path: string;
};
const workspaceSearchIcons = {
  会话: MessageSquare,
  聊天记录: MessagesSquare,
  成员: UserRound,
  智能体: Bot,
  智能体小队: Layers,
  任务: ListTodo,
  项目: Folder,
};

export function WorkspaceSearch() {
  const { workspace } = useTeam(),
    navigate = useNavigate();
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [kind, setKind] = useState<WorkspaceSearchKind>("全部"),
    [active, setActive] = useState(0);
  const returnFocus = useRef<HTMLElement | null>(null),
    searchInput = useRef<HTMLInputElement>(null),
    resultsList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const show = (event: Event) => {
      const target = event instanceof CustomEvent ? event.detail : null;
      const previous = target instanceof HTMLElement ? target : document.activeElement;
      returnFocus.current = previous instanceof HTMLElement ? previous : null;
      setQuery("");
      setKind("全部");
      setActive(0);
      setOpen(true);
    };
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        show(new Event("mw:search"));
      }
    };
    window.addEventListener("mw:search", show);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mw:search", show);
      window.removeEventListener("keydown", key);
    };
  }, []);
  const close = () => setOpen(false);
  const term = query.trim();
  const results = useTeamQuery(
    ["search", term],
    () =>
      request(
        workspace.id,
        "/search?q=" + encodeURIComponent(term),
        z.array(
          z.object({
            id: z.string(),
            kind: z.string(),
            source_id: z.string(),
            title: z.string(),
          }),
        ),
      ),
    open && !!term,
  );
  const items: WorkspaceSearchItem[] = [
    ...(results.data || []).flatMap((r): WorkspaceSearchItem[] => {
      if (r.kind === "issue") return [{key:`issue:${r.id}`,kind:"任务",label:r.title,detail:"任务",path:"/issue/"+r.id}];
      if (r.kind === "project") return [{key:`project:${r.id}`,kind:"项目",label:r.title,detail:"项目",path:"?view=projects&project="+r.id}];
      if (r.kind === "room") return [{key:`room:${r.id}`,kind:"会话",label:r.title,detail:"团队会话",path:"?view=rooms&room="+r.source_id}];
      if (r.kind === "room-message") return [{key:`room-message:${r.id}`,kind:"聊天记录",label:r.title,detail:"团队会话消息",path:"?view=rooms&room="+r.source_id+"&message="+r.id}];
      if (r.kind === "work") return [{key:`work:${r.id}`,kind:r.id===r.source_id?"会话":"聊天记录",label:r.title,detail:"Work",path:"?view=workbench&conversation="+r.source_id}];
      if (r.kind === "member") return [{key:`member:${r.id}`,kind:"成员",label:r.title,detail:"团队成员",path:"?view=settings&members=1"}];
      if (r.kind === "agent") return [{key:`agent:${r.id}`,kind:"智能体",label:r.title,detail:"智能体",path:"?view=agents&agent="+r.id}];
      if (r.kind === "squad") return [{key:`squad:${r.id}`,kind:"智能体小队",label:r.title,detail:"智能体小队",path:"?view=squads&squad="+r.id}];
      if (r.kind === "agent-chat" || r.kind === "agent-chat-message") return [{key:`${r.kind}:${r.id}`,kind:r.kind==="agent-chat"?"会话":"聊天记录",label:r.title,detail:"私聊",path:"?view=agent-chat&chat="+r.source_id}];
      return [];
    }),

  ];
  const visible = items.filter((item) => kind === "全部" || item.kind === kind);
  const selected = Math.min(active, Math.max(0, visible.length - 1));
  const choose = (item: WorkspaceSearchItem) => {
    navigate("/team/" + workspace.slug + item.path);
    close();
  };
  const move = (delta: number) => {
    if (!visible.length) return;
    const next = (selected + delta + visible.length) % visible.length;
    setActive(next);
    resultsList.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.scrollIntoView({ block: "nearest" });
  };
  const busy = results.isPending;
  return open ? (
    <Modal title="全局搜索" onClose={close} finalFocus={() => returnFocus.current} className="workbench-search-dialog">
      <div className="workbench-search-query-row">
      <form className="workbench-search-query" role="search" onSubmit={(event) => {event.preventDefault();if(visible[selected])choose(visible[selected]);}}>
        <Search size={20} aria-hidden="true" />
        <input
          ref={searchInput}
          autoFocus
          type="search"
          aria-label="全局搜索关键词"
          aria-controls="workbench-search-results"
          placeholder="搜索工作区…"
          value={query}
          onChange={(event) => {setQuery(event.target.value);setActive(0);}}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {if(event.key==="Enter")event.preventDefault();return;}
            if (event.key === "ArrowDown") {event.preventDefault();move(1);}
            if (event.key === "ArrowUp") {event.preventDefault();move(-1);}
            if (event.key === "Enter" && visible[selected]) {event.preventDefault();choose(visible[selected]);}
          }}
        />
        {query && <button type="button" aria-label="清除关键词" onClick={() => {setQuery("");setActive(0);searchInput.current?.focus();}}><X size={14}/></button>}
      </form>
      <button type="button" className="workbench-search-close" aria-label="关闭搜索" title="关闭 (Esc)" onClick={close}><X size={17}/></button>
      </div>
      <div className="workbench-search-kinds" role="group" aria-label="结果类型">
        {workspaceSearchKinds.map((value) => <button key={value} type="button" aria-pressed={kind===value} onClick={() => {setKind(value);setActive(0);}}>{value}</button>)}
      </div>
      <Failure error={results.error} />
      <div className="workbench-search-results" id="workbench-search-results" ref={resultsList}>
        {term && visible.length > 0 && <div className="workbench-search-count" role="status">{visible.length} 条结果</div>}
        {visible.map((item,index) => {
          const Icon=workspaceSearchIcons[item.kind];
          return <button key={item.key} type="button" aria-current={index===selected || undefined} onPointerEnter={() => setActive(index)} onFocus={() => setActive(index)} onClick={() => choose(item)}>
            <span className="workbench-search-result-icon"><Icon size={16}/></span><span className="workbench-search-result-label"><strong>{item.label}</strong><small>{item.kind}{item.detail && " · "+item.detail}</small></span><ArrowUpRight size={15}/>
          </button>;
        })}
        {(!term || (!visible.length && !busy && !results.error)) && (
          <div className="workbench-search-empty" role="status">
            <span aria-hidden="true"><Search size={20}/></span>
            <strong>{term ? "没有找到匹配结果" : "快速找到工作内容"}</strong>
            <small>{term ? "试试其他关键词，或切换搜索范围。" : "可按标题、成员或消息关键词搜索。"}</small>
          </div>
        )}
        {term && busy && !visible.length && <div className="workbench-search-empty" role="status">正在搜索…</div>}
      </div>
      <footer className="workbench-search-footer"><span><kbd><ArrowUp size={11}/></kbd><kbd><ArrowDown size={11}/></kbd> 选择</span><span><kbd>↵</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span></footer>
    </Modal>
  ) : null;
}
const Suggestion = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  evidence: z.array(z.string()),
  query: z.string(),
  tone: z.enum(["risk", "progress", "planning"]),
  fresh: z.boolean(),
});
export function WorkSuggestion() {
  const { workspace, user } = useTeam(),
    navigate = useNavigate(), location = useLocation();
  const [offer, setOffer] = useState<z.infer<typeof Suggestion> | null>(null),
    [why, setWhy] = useState(false),
    [expanded, setExpanded] = useState(false);
  const operation = useRef(0); // Odd while an action is in flight; completed actions invalidate older polls.
  const toggle = (next: boolean) => {
    setExpanded(next);
    setWhy(false);
  };
  // New offers update the badge, never cover files/messages with an unsolicited
  // popup. The panel opens only by an explicit click and closes on navigation.
  useEffect(() => {setExpanded(false);setWhy(false);}, [location.key]);
  useEffect(() => {
    let alive = true, pending = false, lastKey = Date.now();
    const key = () => { lastKey = Date.now(); };
    const check = async (action: "check" | "pending") => {
      const version = operation.current;
      if (pending || version % 2 || (action === "check" && (
        document.hidden || Date.now() - lastKey < 8000 ||
        document.querySelector("[role=dialog],.v3-side-chat,.mw-conversation-composer:focus-within")
      ))) return;
      pending = true;
      try {
        const data = await request(workspace.id, "/suggestions", Suggestion.partial(), { action });
        const parsed = Suggestion.safeParse(data);
        if (!alive || version !== operation.current) return;
        setOffer(parsed.success ? parsed.data : null);
      } catch {
        /* Retry on the next foreground check. */
      } finally {
        pending = false;
      }
    };
    setOffer(null);
    setExpanded(false);
    setWhy(false);
    void check("pending");
    window.addEventListener("keydown", key);
    const interval = setInterval(() => void check("check"), 12000);
    return () => {
      alive = false;
      window.removeEventListener("keydown", key);
      clearInterval(interval);
    };
  }, [workspace.id, user.id]);
  const act = useTeamAction(async (action: "snooze" | "open") => {
    if (!offer || operation.current % 2) return;
    operation.current++;
    try {
      if (action === "snooze") {
        await request(workspace.id, "/suggestions", z.object({}), { action, id: offer.id });
        setOffer(null);
        toggle(false);
        return;
      }
      const data = await request(
        workspace.id,
        "/suggestions",
        z.object({ conversationId: z.string(), requestId: z.string(), prompt: z.string() }),
        { action, id: offer.id },
      );
      await request(workspace.id, "/messages", z.object({ id: z.string() }), data);
      await request(workspace.id, "/suggestions", z.object({}), { action: "complete", id: offer.id });
      setOffer(null);
      toggle(false);
      navigate(`/team/${workspace.slug}?view=workbench&conversation=${data.conversationId}`);
    } finally {
      operation.current++;
    }
  });
  return (
    <>
      <button
        className="v3-work-reminder"
        data-offer={offer ? "true" : undefined}
        data-guide-target="work-suggestion"
        title="Work 主动提醒"
        aria-expanded={expanded}
        aria-label={expanded ? "收起 Work 主动提醒" : "展开 Work 主动提醒"}
        onClick={() => toggle(!expanded)}
      >
        <span className="v3-reminder-icon"><Sparkles size={17} /></span>
        {offer && <span className="v3-reminder-copy">有件事想提醒您<i aria-hidden="true" /></span>}
      </button>
      {expanded && (
        <aside className="v3-suggestion" aria-label="Work 主动建议">
          <header>
            <span><Sparkles size={13} />Work · 多想一步</span>
            <button type="button" aria-label="收起主动建议" onClick={() => toggle(false)}><X size={15} /></button>
          </header>
          <div className="v3-suggestion-title" data-risk={offer?.tone === "risk" ? "true" : undefined}>
            <span>{offer?.tone === "risk" ? <ShieldAlert size={20} /> : <Lightbulb size={20} />}</span>
            <h3>{offer?.title ?? "先安心做手头的事"}</h3>
          </div>
          {offer ? (
            <>
              <p>{offer.summary}</p>
              <button type="button" className="v3-suggestion-reason" aria-expanded={why} onClick={() => setWhy(!why)}>
                为什么想到这件事<ChevronDown size={12} />
              </button>
              {why && <ul>{offer.evidence.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
              <Failure error={act.error} />
              <footer>
                <button type="button" disabled={act.isPending} onClick={() => act.mutate("snooze")}>
                  一小时后再说
                </button>
                <button type="button" className="v3-suggestion-action" disabled={act.isPending} onClick={() => act.mutate("open")}>
                  一起看一下<ArrowUpRight size={13} />
                </button>
              </footer>
              <div className="v3-suggestion-query">{offer.query}</div>
            </>
          ) : (
            <p>暂时没有需要提醒的事项。有值得关注的变化，我会在这里告诉您。</p>
          )}
        </aside>
      )}
    </>
  );
}
