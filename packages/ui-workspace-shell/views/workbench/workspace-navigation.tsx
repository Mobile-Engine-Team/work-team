import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import {
  Archive, Bot, ChevronDown, ChevronRight,
  Folder, LayoutGrid, List, MessageSquare, MoreHorizontal, Network, PanelsTopLeft, Pencil, Pin, Sparkles, Users, Workflow,
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useTeam } from "../team/client";
import { Action, Failure, Input, Modal } from "../team/ui";
import { useTeamPeople } from "../team/tasks";
import { request, StatusSchema } from "./api";
import { rememberTeamRoute } from "./team-route";

const itemSchema = z.object({
  room_kind:z.string().nullish(),
  id: z.string(), title: z.string(), kind: z.enum(["issue", "room", "agent", "work"]),
  project_id: z.string().nullable(), project_title: z.string().nullable(),
  related: z.boolean(), status: z.string(), unread: z.number(), tag: z.string(),
  pinned: z.boolean().optional().default(false),
  owned: z.boolean().optional().default(false),
});
type Item = z.infer<typeof itemSchema>;

function statusIcon(status: string) {
  const done=status==="done", blocked=status==="blocked", progress=status==="in_progress" || status==="in_review";
  const color=done?"#3b6fd8":blocked?"#e5484d":progress?"#d9a441":"#71717a";
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style={{color,flexShrink:0}}>
    <circle cx="7" cy="7" r="6" stroke="currentColor" strokeWidth="1.5" fill={done?"currentColor":"none"}/>
    {progress&&<path d="M7 7V3.5a3.5 3.5 0 0 1 0 7Z" fill="currentColor"/>}
    {done&&<path d="m3.4 7.8 2 2 5-5" fill="none" stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>}
    {blocked&&<path d="m4.5 4.5 5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>}
  </svg>;
}

export function WorkspaceNavigation({view,issueId,showTasks,show,pins}:{
  view:string; issueId?:string; showTasks:boolean; show:(entry:string)=>boolean;
  pins:{id:string;name:string}[];
}) {
  const {workspace,user}=useTeam();
  const people=useTeamPeople();
  const counts={
    agents:people.agents.data?.filter(agent=>!agent.archived_at && (agent.system_key!=="mobilework" || !agent.owner_id)).length,
    squads:people.squads.data?.filter(squad=>!squad.archived_at).length,
  };
  const [params,setParams]=useSearchParams();
  const navigate=useNavigate();
  const queryClient=useQueryClient();
  const openPage=(route:Record<string,string>)=>{
    const path="/team/"+workspace.slug+"?"+new URLSearchParams(route);
    rememberTeamRoute(path);
    navigate(path);
  };
  const [allRecent,setAllRecent]=useState(false),[allPins,setAllPins]=useState(false);
  const [showRelated,setShowRelated]=useState(false);
  const [closed,setClosed]=useState<Record<string,boolean>>({});
  const [more,setMore]=useState<Record<string,boolean>>({});
  const [rename,setRename]=useState<Item|null>(null);
  const [renameTitle,setRenameTitle]=useState("");
  const [archive,setArchive]=useState<Item|null>(null);
  const navKey=["team",workspace.id,"navigation",user.id] as const;
  const items=useQuery({queryKey:navKey,
    queryFn:()=>request(workspace.id,"/navigation",z.array(itemSchema)), refetchInterval:5000});
  const refreshNav=()=>void queryClient.invalidateQueries({queryKey:navKey});
  const leaveIfOpen=(item:Item)=>{
    if(item.kind==="room" && view==="rooms" && params.get("room")===item.id) setParams({view:"rooms"});
    else if(item.kind==="work" && view==="workbench" && params.get("conversation")===item.id) setParams({view:"workbench"});
    else if(item.kind==="agent" && view==="agent-chat" && params.get("chat")===item.id) setParams({view:"rooms"});
  };
  const pinAction=useMutation({
    mutationFn:({item,enabled}:{item:Item;enabled:boolean})=>
      request(workspace.id,`/navigation/${item.kind}/${item.id}/pin`,StatusSchema,{enabled},"PUT"),
    onSuccess:refreshNav,
  });
  const renameAction=useMutation({
    mutationFn:({item,title}:{item:Item;title:string})=>
      request(workspace.id,`/navigation/${item.kind}/${item.id}`,z.object({status:z.string(),title:z.string().optional()}),{title},"PUT"),
    onSuccess:()=>{setRename(null);refreshNav();},
  });
  const archiveAction=useMutation({
    mutationFn:({item}:{item:Item})=>
      request(workspace.id,`/navigation/${item.kind}/${item.id}/archive`,StatusSchema,{enabled:true},"PUT"),
    onSuccess:(_data,vars)=>{leaveIfOpen(vars.item);setArchive(null);refreshNav();},
  });
  const recent=(items.data||[]).filter(i=>i.kind!=="issue");
  const groups=new Map<string,Item[]>();
  for(const row of items.data||[]){
    if(!row.related || row.kind!=="issue") continue;
    const key=row.project_id||"";
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  function active(row:Item){
    if(row.kind==="issue") return issueId===row.id;
    return (row.kind==="room" && view==="rooms" && params.get("room")===row.id)
      || (row.kind==="work" && view==="workbench" && params.get("conversation")===row.id)
      || (row.kind==="agent" && view==="agent-chat" && params.get("chat")===row.id);
  }
  function open(row:Item){
    if(row.kind==="issue") navigate("/team/"+workspace.slug+"/issue/"+row.id);
    else if(row.kind==="room") openPage({view:"rooms",room:row.id});
    else if(row.kind==="work") openPage({view:"workbench",conversation:row.id});
    else openPage({view:"agent-chat",chat:row.id});
  }
  function visible(rows:Item[],limit:number,expanded:boolean){
    return rows.filter((row,index)=>expanded || index<limit || active(row) || row.unread>0 || row.pinned);
  }
  function canRename(item:Item){
    return item.kind==="work" || item.kind==="agent" || (item.kind==="room" && item.owned);
  }
  function row(item:Item,options?:{allowMenu?:boolean}){
    const label=item.title+(item.unread?"，"+item.unread+" 条未读":"")+(item.pinned?"，已置顶":"");
    const allowMenu=options?.allowMenu!==false && item.kind!=="issue";
    const busy=pinAction.isPending||renameAction.isPending||archiveAction.isPending;
    const kindLabel=item.kind==="room"?(item.room_kind==="direct"?"私聊":"群聊"):item.kind==="work"?"团队助手":item.kind==="agent"?"智能体":"";
    return <div key={item.kind+item.id} className={"mw-nav-item"+(item.pinned?" is-pinned":"")}>
      <button type="button" className="mw-nav-row" data-kind={item.kind} title={label}
        aria-label={kindLabel?label+"，"+kindLabel:label}
        aria-current={active(item)?"page":undefined} onClick={()=>open(item)}>
        {kindLabel ? <span className="mw-nav-session">
          <span className="mw-nav-session-title">
            {item.pinned && <Pin size={11} className="mw-nav-session-pin"/>}
            {item.kind==="work"?<Sparkles size={13}/>:<MessageSquare size={13}/>}
            <span>{item.title}</span>
            {item.unread>0&&<b>{item.unread>99?"99+":item.unread}</b>}
          </span>
          <span className="mw-nav-session-meta">
            <em className="mw-nav-session-kind">{kindLabel}</em>
            {item.tag&&item.tag!==kindLabel&&item.tag!=="Work"&&<em>{item.tag}</em>}
          </span>
        </span> : <>
          {statusIcon(item.status)}
          <span>{item.title}</span>{item.tag&&<em>{item.tag}</em>}
          {item.unread>0&&<b>{item.unread>99?"99+":item.unread}</b>}
        </>}
      </button>
      {allowMenu&&<DropdownMenu>
        <DropdownMenuTrigger render={<button type="button" className="mw-nav-row-menu" aria-label={item.title+" 会话操作"}/>}>
          <MoreHorizontal size={14}/>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="right">
          <DropdownMenuItem disabled={busy} onClick={()=>pinAction.mutate({item,enabled:!item.pinned})}>
            <Pin size={15}/>{item.pinned?"取消置顶":"置顶会话"}
          </DropdownMenuItem>
          {canRename(item)&&<DropdownMenuItem disabled={busy} onClick={()=>{renameAction.reset();setRenameTitle(item.title);setRename(item);}}>
            <Pencil size={15}/>重命名
          </DropdownMenuItem>}
          <DropdownMenuItem disabled={busy} onClick={()=>{archiveAction.reset();setArchive(item);}}>
            <Archive size={15}/>归档会话
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>;
  }
  const actionError=pinAction.error||renameAction.error||archiveAction.error;
  return <>
    <nav aria-label="空间导航" className="mw-space-links" data-guide-target="nav-space-links">
      {([{id:"settings",label:"协作空间",Icon:Users,count:undefined},{id:"agents",label:"智能体",Icon:Bot,count:counts.agents},{id:"squads",label:"智能体小队",Icon:Network,count:counts.squads}])
        .filter(item=>show(item.id)).map(({id,label,Icon,count})=><button key={id} aria-current={view===id?"page":undefined}
        data-guide-target={"nav-"+id}
        onClick={()=>openPage({view:id})}><Icon size={16}/><span>{label}</span>{count!==undefined&&<small>{count}</small>}</button>)}
    </nav>
    <div className="wb-sidebar-scroll mw-sidebar-regions">
      <section aria-label="看板视图" data-guide-target="nav-boards"><header><span>看板视图</span>{showTasks&&<button aria-label="浏览全部视图" title="浏览全部视图" onClick={()=>openPage({view:"tasks",directory:"1"})}><List size={14}/></button>}</header>
        {showTasks&&<button className="mw-nav-row" data-guide-target="nav-tasks" aria-current={view==="tasks"&&!params.has("scope")&&!params.has("directory")?"page":undefined} onClick={()=>openPage({view:"tasks"})}><LayoutGrid size={15}/><span>全部任务</span></button>}
        <button className="mw-nav-row" data-guide-target="nav-projects" aria-current={view==="projects" || (!!issueId && params.has("project"))?"page":undefined} onClick={()=>openPage({view:"projects"})}><Folder size={15}/><span>全部项目</span></button>
        {(allPins?pins:pins.slice(0,3)).map(p=><button className="mw-nav-row" key={p.id} aria-current={params.get("pin")===p.id?"page":undefined} onClick={()=>openPage({view:"workbench",pin:p.id})}><PanelsTopLeft size={15}/><span>{p.name}</span></button>)}
        {pins.length>3&&<button className="mw-nav-more" onClick={()=>setAllPins(!allPins)}>{allPins?"收起":"显示更多（"+(pins.length-3)+"）"}</button>}
      </section>
      <section aria-label="最近会话" data-guide-target="nav-recents">
        <header><span>最近会话</span>
          {(show("auto-tasks") || groups.size>0) && <DropdownMenu>
            <DropdownMenuTrigger nativeButton={false} render={<button type="button" className="mw-room-browser" aria-label="更多侧栏入口"><MoreHorizontal size={16}/></button>}/>
            <DropdownMenuContent align="end">
              {groups.size>0 && <DropdownMenuItem onClick={()=>setShowRelated(value=>!value)}>{showRelated ? "隐藏与我有关的任务" : "显示与我有关的任务"}</DropdownMenuItem>}
              {show("auto-tasks") && <DropdownMenuItem data-guide-target="nav-auto-tasks" onClick={()=>openPage({view:"auto-tasks"})}><Workflow size={15}/>自动任务</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>}
        </header>
        {visible(recent,5,allRecent).map(item=>row(item,{allowMenu:true}))}
        {recent.length>5&&<button className="mw-nav-more" onClick={()=>setAllRecent(!allRecent)}>{allRecent?"收起":"查看全部会话"}<ChevronDown size={12}/></button>}
        {items.data&&!recent.length&&<p>没有匹配的会话</p>}
        <Failure error={items.error||actionError} retry={()=>{pinAction.reset();renameAction.reset();archiveAction.reset();void items.refetch();}}/>
      </section>
      {showRelated && groups.size>0 && <section aria-label="与我有关"><header>与我有关</header>
        {[...groups.entries()].map(([id,rows])=>{
          const title=rows[0].project_title||"未关联项目", unread=rows.reduce((sum,i)=>sum+i.unread,0);
          const sorted=[...rows].sort((a,b)=>Number(a.kind==="issue")-Number(b.kind==="issue"));
          return <div className="v3-nav-folder" key={id}>
            <button aria-label={(closed[id]?"展开项目 ":"收起项目 ")+title} aria-expanded={!closed[id]} onClick={()=>setClosed({...closed,[id]:!closed[id]})}>
              <ChevronRight className={!closed[id]?"open":""} size={11}/><Folder size={15}/><span>{title}</span><small className={unread?"mw-folder-unread":undefined}>{unread?unread+" 未读":rows.length}</small>
            </button>
            {!closed[id]&&<div>{visible(sorted,4,more[id]).map(item=>row(item,{allowMenu:item.kind!=="issue"}))}
              {rows.length>4&&<button className="mw-nav-more" onClick={()=>setMore({...more,[id]:!more[id]})}>{more[id]?"收起":"查看其余 "+(rows.length-4)+" 条"}<ChevronDown size={11}/></button>}
            </div>}
          </div>;
        })}
      </section>}
    </div>
    {rename&&<Modal title="重命名会话" onClose={()=>!renameAction.isPending&&setRename(null)}>
      <p>为「{rename.title}」设置新的显示名称。</p>
      <Input aria-label="会话名称" value={renameTitle} maxLength={100} autoFocus
        onChange={e=>setRenameTitle(e.target.value)}
        onKeyDown={e=>{if(e.key==="Enter"&&renameTitle.trim()&&renameTitle.trim()!==rename.title) renameAction.mutate({item:rename,title:renameTitle.trim()});}}/>
      <Failure error={renameAction.error}/>
      <div className="team-actions">
        <Action disabled={renameAction.isPending} onClick={()=>setRename(null)}>取消</Action>
        <Action primary disabled={renameAction.isPending||!renameTitle.trim()||renameTitle.trim()===rename.title}
          onClick={()=>renameAction.mutate({item:rename,title:renameTitle.trim()})}>保存</Action>
      </div>
    </Modal>}
    {archive&&<Modal title="归档会话" onClose={()=>!archiveAction.isPending&&setArchive(null)}>
      <p>{archive.kind==="room"
        ? `归档后，「${archive.title}」会从你的最近会话中移除，其他成员不受影响。`
        : `归档后，「${archive.title}」会从最近会话中移除。`}</p>
      <Failure error={archiveAction.error}/>
      <div className="team-actions">
        <Action disabled={archiveAction.isPending} onClick={()=>setArchive(null)}>取消</Action>
        <Action primary disabled={archiveAction.isPending} onClick={()=>archiveAction.mutate({item:archive})}>确认归档</Action>
      </div>
    </Modal>}
  </>;
}
