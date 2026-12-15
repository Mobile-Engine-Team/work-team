import {useEffect,useRef,useState} from "react";
import {useNavigate} from "react-router-dom";
import {useQuery} from "@tanstack/react-query";
import {ArrowUpRight,Bell,Check,CheckCheck,Inbox,X} from "lucide-react";
import type {InboxItem} from "@multica/core/types";
import {z} from "zod";
import {request} from "../workbench/api";
import {teamApi,useTeam,useTeamAction,useTeamQuery} from "./client";
import {memberPrimary} from "./member-display";
import {useDevicePreferences} from "./device-preferences";
import {playMessageSound,unlockNotificationSound} from "./notification-sound";
import {
  NOTICE_FILTERS,
  matchesNoticeFilter,
  noticeBadge,
  noticeEmptyHint,
  noticeRelativeTime,
  presentNotice,
  type NoticeFilter,
} from "./notice-model";
import {Failure} from "./ui";

const roomContexts=z.record(z.string(),z.object({actor:z.string(),preview:z.string(),source:z.string()}));
type RoomContext=z.infer<typeof roomContexts>[string];

export const inboxKey=(workspace:string,user:string)=>["team",workspace,"inbox",false,user] as const;
export function useNotificationItems(){
  const {workspace,user}=useTeam();
  return useQuery({queryKey:inboxKey(workspace.id,user.id),queryFn:()=>teamApi.listInbox(),refetchInterval:5000});
}

export function NotificationCenter(){
  const {workspace,user}=useTeam(),navigate=useNavigate();
  const [open,setOpen]=useState(false),[all,setAll]=useState(false),[filter,setFilter]=useState<NoticeFilter>("important"),[toastId,setToastId]=useState("");
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null),previous=useRef<Set<string>|null>(null);
  const items=useNotificationItems();
  const device=useDevicePreferences();
  const soundEnabled=device.data?.messageSound!==false;
  const unread=items.data?.filter(item=>!item.read)||[];
  const pool=all?(items.data||[]):unread;
  const rows=pool.filter(item=>{const view=presentNotice(item);return matchesNoticeFilter(view.kind,filter,String(item.type),view.priority);});
  const toast=unread.find(item=>item.id===toastId);
  const room=useQuery({queryKey:[...inboxKey(workspace.id,user.id),"room-context"],
    queryFn:()=>request(workspace.id,"/room-notices",roomContexts),
    enabled:(open||!!toast)&&rows.some(item=>item.details?.room_id),staleTime:0,refetchInterval:5000,retry:false});
  const contexts=room.isError?undefined:room.data;
  const commentsVisible=(open||!!toast)&&rows.some(item=>item.type==="new_comment");
  const members=useTeamQuery(["members"],()=>teamApi.listMembers(workspace.id),commentsVisible);
  const agents=useTeamQuery(["agents"],()=>teamApi.listAgents({workspace_id:workspace.id}),commentsVisible&&rows.some(item=>item.type==="new_comment"&&item.actor_type==="agent"));
  const presentItem=(item:InboxItem)=>presentNotice(item,contexts?.[item.id],item.type!=="new_comment"?undefined:
    item.actor_type==="agent"?agents.data?.find(agent=>agent.id===item.actor_id)?.name:memberPrimary(members.data?.find(member=>member.user_id===item.actor_id)));
  const mark=useTeamAction((id:string)=>teamApi.markInboxRead(id));
  const markAll=useTeamAction(()=>teamApi.markAllInboxRead());
  const close=()=>{setOpen(false);trigger.current?.focus()};
  const filterCount=(id:NoticeFilter)=>pool.filter(item=>{const view=presentNotice(item);return matchesNoticeFilter(view.kind,id,String(item.type),view.priority);}).length;
  useEffect(()=>{
    const unlock=()=>unlockNotificationSound();
    window.addEventListener("pointerdown",unlock,{once:true,passive:true});
    window.addEventListener("keydown",unlock,{once:true});
    return ()=>{window.removeEventListener("pointerdown",unlock);window.removeEventListener("keydown",unlock)};
  },[]);
  useEffect(()=>{
    const base=document.title.replace(/^\(\d+\+?\) /,"");
    document.title=unread.length?`(${noticeBadge(unread.length)}) ${base}`:base;
    return ()=>{document.title=base};
  },[unread.length]);
  useEffect(()=>{
    if(!items.data)return;
    // Prefer high-value events for toast (assignment / @me / agent alert) over plain chat.
    const candidates=items.data.filter(item=>!item.read&&!item.details?.invitation_id&&!previous.current?.has(item.id));
    const fresh=candidates.find(item=>presentNotice(item).priority)||candidates[0];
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
  const emptyHint=noticeEmptyHint(filter,all);
  return <div className="v3-top-actions"><span>MW-V1.0.1</span>
    <button ref={trigger} className={"mw-notice-bell"+(open?" is-active":"")} aria-label={"通知"+(unread.length?"，"+unread.length+" 条未读":"")} aria-expanded={open} aria-controls={open?"mw-notice-panel":undefined} title="通知" onClick={()=>{if(open)close();else{setToastId("");setOpen(true)}}}>
      <Bell size={16}/>{unread.length>0&&<b>{noticeBadge(unread.length)}</b>}
    </button>
    {open&&<><div className="mw-notice-scrim" onClick={close}/>
      <aside id="mw-notice-panel" className="mw-notice-panel" role="dialog" aria-label="通知中心" tabIndex={-1} ref={panel}>
        <header><div><h2>通知</h2><p>{unread.length?"重要通知优先：执行失败、@相关、状态变更、指派与截止提醒":"默认展示重要通知；其他信息可按任务、会话、团队查看"}</p></div><button aria-label="关闭通知" onClick={close}><X size={18}/></button></header>
        <div className="mw-notice-tools"><div role="tablist" aria-label="已读筛选">
          <button role="tab" aria-selected={!all} onClick={()=>setAll(false)}>未读{unread.length>0&&<span>{noticeBadge(unread.length)}</span>}</button>
          <button role="tab" aria-selected={all} onClick={()=>setAll(true)}>全部</button></div>
          <button className="mw-notice-read-all" disabled={!unread.length||markAll.isPending} onClick={()=>markAll.mutate()}><CheckCheck size={14}/>全部已读</button>
        </div>
        <div className="mw-notice-filters" role="tablist" aria-label="通知分类">
          {NOTICE_FILTERS.map(f=>{
            const count=filterCount(f.id);
            return <button key={f.id} role="tab" aria-selected={filter===f.id} className={"mw-notice-filter"+(filter===f.id?" is-active":"")} onClick={()=>setFilter(f.id)}>
              {f.label}{count>0&&filter!==f.id&&<span>{noticeBadge(count)}</span>}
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
                <div><div className="mw-notice-item-heading"><strong>{title}</strong><time dateTime={item.created_at} title={new Date(item.created_at).toLocaleString("zh-CN")}>{noticeRelativeTime(item.created_at)}</time></div>
                {summary&&<p>{summary}</p>}<small>{label}{source&&<><i/><span>{source}</span></>}</small></div></button>
              {!item.read&&<button className="mw-notice-read" title="标为已读" aria-label={"标为已读："+title} disabled={mark.isPending} onClick={()=>mark.mutate(item.id)}><Check size={14}/></button>}
            </article>;
          })}
          {items.isPending&&<p className="mw-notice-empty" role="status">正在读取通知…</p>}
          {items.data&&!rows.length&&<div className="mw-notice-empty"><span>{all?<Inbox size={25}/>:<CheckCheck size={25}/>}</span><h3>{emptyHint}</h3><p>{filter==="important"?"没有重要通知时，可切换到任务、会话或团队查看其他信息。":filter.startsWith("other_")?"此类其他信息为空；重要通知不会出现在这里。":"重要通知与其他信息（任务 / 会话 / 团队）分开浏览。"}</p></div>}
        </div><footer><span className="mw-notice-live"/>重要通知 · 任务 · 会话 · 团队 · 实时同步</footer>
      </aside></>}
    {toast&&toastView&&!open&&<div className={"mw-notice-toast"+(toastView.priority?" is-priority":"")}><button className="mw-notice-toast-open" onClick={()=>go(toast)}>
      <span className={"mw-notice-icon kind-"+toastView.kind}><toastView.Icon size={17}/></span><div role="status"><strong>{toastView.title}</strong>
      {toastView.summary&&<p>{toastView.summary}</p>}<small>{toastView.label}{toastView.source?" · "+toastView.source:""}<ArrowUpRight size={12}/></small></div></button>
      <button className="mw-notice-toast-close" aria-label="关闭消息提醒" onClick={()=>setToastId("")}><X size={15}/></button></div>}
  </div>;
}
