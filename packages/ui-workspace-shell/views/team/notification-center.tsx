import {useEffect,useRef,useState} from "react";
import {useNavigate} from "react-router-dom";
import {useQuery} from "@tanstack/react-query";
import {AlertTriangle,ArrowUpRight,AtSign,Bell,Check,CheckCheck,Inbox,ListTodo,MessageSquare,Users,X} from "lucide-react";
import type {InboxItem} from "@multica/core/types";
import {z} from "zod";
import {request} from "../workbench/api";
import {teamApi,useTeam,useTeamAction,useTeamQuery} from "./client";
import {memberPrimary} from "./member-display";
import {useDevicePreferences} from "./device-preferences";
import {playMessageSound,unlockNotificationSound} from "./notification-sound";
import {AGENT_ALERT_TYPES,TASK_NOTICE_TYPES} from "./task-roles";
import {Failure} from "./ui";

const roomContexts=z.record(z.string(),z.object({actor:z.string(),preview:z.string(),source:z.string()}));
type RoomContext=z.infer<typeof roomContexts>[string];
type NoticeKind="invitation"|"mention"|"assignment"|"message"|"task"|"agent"|"other";
type NoticeFilter="all"|"priority"|"task"|"mention"|"agent"|"chat";

const badge=(n:number)=>n>99?"99+":n;
function relativeTime(value:string){
  const date=new Date(value);
  if(!Number.isFinite(+date))return "较早";
  const mins=Math.max(0,Math.floor((Date.now()-+date)/60_000));
  return mins<1?"刚刚":mins<60?`${mins} 分钟前`:mins<1440?`${Math.floor(mins/60)} 小时前`:date.toLocaleDateString("zh-CN",{month:"numeric",day:"numeric"});
}
export const inboxKey=(workspace:string,user:string)=>["team",workspace,"inbox",false,user] as const;
export function useNotificationItems(){
  const {workspace,user}=useTeam();
  return useQuery({queryKey:inboxKey(workspace.id,user.id),queryFn:()=>teamApi.listInbox(),refetchInterval:5000});
}

function present(item:InboxItem, room?:RoomContext, actor?:string){
  const d=item.details,type=String(item.type),invitation=!!d?.invitation_id;
  const mention=String(d?.mentioned)==="true" || ["mentioned","mention"].includes(type);
  const assignment=["issue_assigned","assignment","assigned","project_handoff"].includes(type);
  const comment=type==="new_comment";
  const agentAlert=AGENT_ALERT_TYPES.has(type);
  const kind:NoticeKind=invitation?"invitation":agentAlert?"agent":mention?"mention":assignment?"assignment":d?.room_id||comment?"message":item.issue_id||type==="agent_completed"?"task":"other";
  const Icon=kind==="invitation"?Users:kind==="mention"?AtSign:kind==="agent"?AlertTriangle:kind==="assignment"||kind==="task"?ListTodo:kind==="other"?Bell:MessageSquare;
  const title=room?.actor?room.actor+(mention?" 提到了你":" 发来新消息"):comment&&actor?actor+" 评论了任务":item.title;
  const summary=room?.preview||item.body;
  const label={invitation:"邀请通知",mention:"@我",assignment:"任务指派",message:"普通消息",task:"任务动态",agent:"智能体异常",other:"协作动态"}[kind];
  const source=room?.source||(invitation?(d?.invitation_status==="accepted"?"邀请确认":"协作邀请"):d?.room_id?"会话":comment&&actor?item.title:item.issue_id?"任务":d?.project_id?"项目":"");
  const priority=kind==="invitation"||kind==="mention"||kind==="assignment"||kind==="agent"||(kind==="task"&&TASK_NOTICE_TYPES.has(type));
  return {Icon,title,summary,label,source,kind,priority};
}

function matchesFilter(kind:NoticeKind,filter:NoticeFilter,type:string){
  if(filter==="all")return true;
  if(filter==="priority")return kind==="invitation"||kind==="mention"||kind==="assignment"||kind==="agent"||(kind==="task"&&TASK_NOTICE_TYPES.has(type));
  if(filter==="task")return kind==="assignment"||kind==="task"||kind==="agent";
  if(filter==="mention")return kind==="mention";
  if(filter==="agent")return kind==="agent";
  if(filter==="chat")return kind==="message";
  return true;
}

const FILTERS:{id:NoticeFilter;label:string}[]=[
  {id:"priority",label:"拍板"},
  {id:"all",label:"全部"},
  {id:"task",label:"仅看任务"},
  {id:"mention",label:"@我"},
  {id:"agent",label:"智能体异常"},
  {id:"chat",label:"普通消息"},
];

export function NotificationCenter(){
  const {workspace,user}=useTeam(),navigate=useNavigate();
  const [open,setOpen]=useState(false),[all,setAll]=useState(false),[filter,setFilter]=useState<NoticeFilter>("priority"),[toastId,setToastId]=useState("");
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null),previous=useRef<Set<string>|null>(null);
  const items=useNotificationItems();
  const device=useDevicePreferences();
  const soundEnabled=device.data?.messageSound!==false;
  const unread=items.data?.filter(item=>!item.read)||[];
  const pool=all?(items.data||[]):unread;
  const rows=pool.filter(item=>matchesFilter(present(item).kind,filter,String(item.type)));
  const toast=unread.find(item=>item.id===toastId);
  const room=useQuery({queryKey:[...inboxKey(workspace.id,user.id),"room-context"],
    queryFn:()=>request(workspace.id,"/room-notices",roomContexts),
    enabled:(open||!!toast)&&rows.some(item=>item.details?.room_id),staleTime:0,refetchInterval:5000,retry:false});
  const contexts=room.isError?undefined:room.data;
  const commentsVisible=(open||!!toast)&&rows.some(item=>item.type==="new_comment");
  const members=useTeamQuery(["members"],()=>teamApi.listMembers(workspace.id),commentsVisible);
  const agents=useTeamQuery(["agents"],()=>teamApi.listAgents({workspace_id:workspace.id}),commentsVisible&&rows.some(item=>item.type==="new_comment"&&item.actor_type==="agent"));
  const presentItem=(item:InboxItem)=>present(item,contexts?.[item.id],item.type!=="new_comment"?undefined:
    item.actor_type==="agent"?agents.data?.find(agent=>agent.id===item.actor_id)?.name:memberPrimary(members.data?.find(member=>member.user_id===item.actor_id)));
  const mark=useTeamAction((id:string)=>teamApi.markInboxRead(id));
  const markAll=useTeamAction(()=>teamApi.markAllInboxRead());
  const close=()=>{setOpen(false);trigger.current?.focus()};
  const filterCount=(id:NoticeFilter)=>pool.filter(item=>matchesFilter(present(item).kind,id,String(item.type))).length;
  useEffect(()=>{
    const unlock=()=>unlockNotificationSound();
    window.addEventListener("pointerdown",unlock,{once:true,passive:true});
    window.addEventListener("keydown",unlock,{once:true});
    return ()=>{window.removeEventListener("pointerdown",unlock);window.removeEventListener("keydown",unlock)};
  },[]);
  useEffect(()=>{
    const base=document.title.replace(/^\(\d+\+?\) /,"");
    document.title=unread.length?`(${badge(unread.length)}) ${base}`:base;
    return ()=>{document.title=base};
  },[unread.length]);
  useEffect(()=>{
    if(!items.data)return;
    // Prefer high-value events for toast (assignment / @me / agent alert) over plain chat.
    const candidates=items.data.filter(item=>!item.read&&!item.details?.invitation_id&&!previous.current?.has(item.id));
    const fresh=candidates.find(item=>present(item).priority)||candidates[0];
    if(previous.current && fresh){
      if(soundEnabled)playMessageSound();
      if(!open && document.visibilityState==="visible" && document.hasFocus())setToastId(fresh.id);
    }
    previous.current=new Set(items.data.map(item=>item.id));
  },[items.data,open,soundEnabled]);
  useEffect(()=>{
    if(!toastId)return;
    const timer=window.setTimeout(()=>setToastId(""),7000);
    return ()=>window.clearTimeout(timer);
  },[toastId]);
  useEffect(()=>{
    if(!open)return;
    panel.current?.focus();
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close()}};
    window.addEventListener("keydown",escape,true);
    return ()=>window.removeEventListener("keydown",escape,true);
  },[open]);
  const go=(item:InboxItem)=>{
    if(!item.read)mark.mutate(item.id);
    const base="/team/"+workspace.slug,d=item.details;
    if(d?.invitation_id && d.invitation_status==="pending")navigate(base+"?invitation="+encodeURIComponent(d.invitation_id));
    else if(d?.invitation_id && d.invitation_status==="accepted")navigate(base+"?view=settings&members=1");
    else if(d?.room_id)navigate(base+"?"+new URLSearchParams({view:"rooms",room:d.room_id,...(d.message_id?{message:d.message_id}:{})}));
    else if(item.issue_id)navigate(base+"/issue/"+item.issue_id+(d?.comment_id?"?comment="+encodeURIComponent(d.comment_id):""));
    else if(d?.project_id)navigate(base+"?"+new URLSearchParams({view:"projects",project:d.project_id}));
    else navigate(base+"?view=inbox");
    setOpen(false);setToastId("");
  };
  const toastView=toast&&presentItem(toast);
  const emptyHint=filter==="agent"?"暂无智能体异常告警":filter==="task"?"暂无任务相关通知":filter==="mention"?"暂无 @ 你的消息":filter==="chat"?"暂无普通聊天消息":filter==="priority"?"暂无待拍板事项":all?"还没有协作动态":"暂时没有未读通知";
  return <div className="v3-top-actions"><span>MW-V1.0.1</span>
    <button ref={trigger} className={"mw-notice-bell"+(open?" is-active":"")} aria-label={"通知"+(unread.length?"，"+unread.length+" 条未读":"")} aria-expanded={open} aria-controls={open?"mw-notice-panel":undefined} title="通知" onClick={()=>{if(open)close();else{setToastId("");setOpen(true)}}}>
      <Bell size={16}/>{unread.length>0&&<b>{badge(unread.length)}</b>}
    </button>
    {open&&<><div className="mw-notice-scrim" onClick={close}/>
      <aside id="mw-notice-panel" className="mw-notice-panel" role="dialog" aria-label="通知中心" tabIndex={-1} ref={panel}>
        <header><div><h2>通知</h2><p>{unread.length?"待拍板事项已置顶分类，可集中处理后再看其他通知":"默认展示拍板：任务指派、@我与智能体异常"}</p></div><button aria-label="关闭通知" onClick={close}><X size={18}/></button></header>
        <div className="mw-notice-tools"><div role="tablist" aria-label="已读筛选">
          <button role="tab" aria-selected={!all} onClick={()=>setAll(false)}>未读{unread.length>0&&<span>{badge(unread.length)}</span>}</button>
          <button role="tab" aria-selected={all} onClick={()=>setAll(true)}>全部</button></div>
          <button className="mw-notice-read-all" disabled={!unread.length||markAll.isPending} onClick={()=>markAll.mutate()}><CheckCheck size={14}/>全部已读</button>
        </div>
        <div className="mw-notice-filters" role="tablist" aria-label="通知分类">
          {FILTERS.map(f=>{
            const count=filterCount(f.id);
            return <button key={f.id} role="tab" aria-selected={filter===f.id} className={"mw-notice-filter"+(filter===f.id?" is-active":"")} onClick={()=>setFilter(f.id)}>
              {f.label}{count>0&&filter!==f.id&&<span>{badge(count)}</span>}
            </button>;
          })}
        </div>
        <Failure error={items.error} retry={()=>void items.refetch()}/>
        <Failure error={mark.error} retry={()=>{if(mark.variables)mark.mutate(mark.variables)}}/>
        <Failure error={markAll.error} retry={()=>markAll.mutate()}/>
        <div className="mw-notice-list">
          {rows.map(item=>{
            const {kind,Icon,title,summary,label,source,priority}=presentItem(item);
            return <article className={"mw-notice-item"+(!item.read?" is-unread":"")+(priority?" is-priority":"")} key={item.id}>
              <button className="mw-notice-open" onClick={()=>go(item)}><span className={"mw-notice-icon kind-"+kind}><Icon size={17}/></span>
                <div><div className="mw-notice-item-heading"><strong>{title}</strong><time dateTime={item.created_at} title={new Date(item.created_at).toLocaleString("zh-CN")}>{relativeTime(item.created_at)}</time></div>
                {summary&&<p>{summary}</p>}<small>{label}{source&&<><i/><span>{source}</span></>}</small></div></button>
              {!item.read&&<button className="mw-notice-read" title="标为已读" aria-label={"标为已读："+title} disabled={mark.isPending} onClick={()=>mark.mutate(item.id)}><Check size={14}/></button>}
            </article>;
          })}
          {items.isPending&&<p className="mw-notice-empty" role="status">正在读取通知…</p>}
          {items.data&&!rows.length&&<div className="mw-notice-empty"><span>{all?<Inbox size={25}/>:<CheckCheck size={25}/>}</span><h3>{emptyHint}</h3><p>{filter==="chat"?"普通聊天不再与任务指派混排。":filter==="priority"?"没有需要你拍板的事项时，可切换到其他分类查看。":"任务指派、@我和智能体异常会进入拍板分类。"}</p></div>}
        </div><footer><span className="mw-notice-live"/>拍板 · 任务 · 智能体异常 · 实时同步</footer>
      </aside></>}
    {toast&&toastView&&!open&&<div className={"mw-notice-toast"+(toastView.priority?" is-priority":"")}><button className="mw-notice-toast-open" onClick={()=>go(toast)}>
      <span className={"mw-notice-icon kind-"+toastView.kind}><toastView.Icon size={17}/></span><div role="status"><strong>{toastView.title}</strong>
      {toastView.summary&&<p>{toastView.summary}</p>}<small>{toastView.label}{toastView.source?" · "+toastView.source:""}<ArrowUpRight size={12}/></small></div></button>
      <button className="mw-notice-toast-close" aria-label="关闭消息提醒" onClick={()=>setToastId("")}><X size={15}/></button></div>}
  </div>;
}
