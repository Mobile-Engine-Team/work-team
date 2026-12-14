import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ArrowUpRight, Check, CheckCheck, Clock, Filter, Inbox, Users } from "lucide-react";
import { z } from "zod";
import { request } from "../workbench/api";
import { actionInboxTarget, useActionInbox, type ActionInboxItem as InboxItem } from "./action-inbox";
import { teamApi, teamServer, useTeam, useTeamAction } from "./client";
import { teamFetch } from "./request-transport";
import { presentNotice } from "./notice-model";
import { TeamMcpConfirmationCard } from "./team-mcp-confirmation";
import { CollapsibleMessage } from "./collapsible-message";
import { Failure } from "./ui";

const kinds = [
  ["all", "全部事项类型"],
  ["review", "AI 待验收"],
  ["mcp", "外发审批"],
  ["mention", "@ 提及与回复"],
  ["blueprint", "蓝图待办"],
  ["task", "任务待办"],
  ["patrol", "Work 巡检提醒"],
  ["invitation", "协作邀请"],
] as const;

function actionKind(item:InboxItem) {
  const type = String(item.type);
  if (type.startsWith("team_mcp_confirmation")) return "mcp";
  if (type.startsWith("work_patrol_")) return "patrol";
  if (item.details?.invitation_id) return "invitation";
  if (type === "review_requested" || type === "delivery_supplement" || /待验收/.test(item.title)) return "review";
  if (type.includes("blueprint") || /前置.*就绪/.test(item.title)) return "blueprint";
  if (presentNotice(item).kind === "mention" || type.includes("reply")) return "mention";
  return "task";
}

const stamp = new Intl.DateTimeFormat("zh-CN", {
  month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23",
});
const ok = z.object({ok:z.literal(true)});

export function TeamInbox({onOpen}: {onOpen:(id:string,commentId?:string)=>void}) {
  const {workspace,user} = useTeam();
  const navigate = useNavigate();
  const [processed,setProcessed] = useState(false);
  const [teamId,setTeamId] = useState("");
  const [kind,setKind] = useState("all");
  const [order,setOrder] = useState("newest");

  const spaces = useQuery({
    queryKey:["team","workspaces"],
    queryFn:()=>teamApi.listWorkspaces(),
    refetchInterval:5000,
  });
  const teams = (spaces.data || []).filter(team=>team.kind!=="personal");
  const teamById = new Map(teams.map(team=>[team.id,team]));
  const active = useActionInbox(user.id,teams,false,true);
  const history = useActionInbox(user.id,teams,true);
  const selected = teamById.has(teamId) ? teamId : "";
  const notices = (queries:typeof active) => Array.from(new Map(
    queries.flatMap(query=>query.isError ? [] : query.data || [])
      .filter(item=>teamById.has(item.workspace_id))
      .map(item=>[`${item.workspace_id}:${item.id}`,item]),
  ).values());
  const pendingItems = notices(active);
  const doneItems = notices(history);
  const currentItems = processed ? doneItems : pendingItems;
  const count = (items:InboxItem[], ws=selected) =>
    items.filter(item=>!ws || item.workspace_id===ws).length;
  const scoped = currentItems.filter(item=>!selected || item.workspace_id===selected);
  const minDate = order==="day" ? Date.now()-86_400_000 : order==="week" ? Date.now()-604_800_000 : 0;
  const rows = scoped.filter(item=>(kind==="all" || actionKind(item)===kind) && Date.parse(item.created_at)>=minDate)
    .sort((a,b)=>order==="oldest" ? Date.parse(a.created_at)-Date.parse(b.created_at) : Date.parse(b.created_at)-Date.parse(a.created_at));

  const action = useTeamAction(async ({items,value}: {items:InboxItem[]; value:boolean}) => {
    const byTeam = new Map<string,string[]>();
    for (const item of items) {
      if (!teamById.has(item.workspace_id)) continue;
      const ids = byTeam.get(item.workspace_id) || [];
      ids.push(item.id);
      byTeam.set(item.workspace_id,ids);
    }
    for (const [ws,ids] of byTeam) {
      for (let start=0; start<ids.length; start+=200) {
        await request(ws,"/inbox-actions",ok,{ids:ids.slice(start,start+200),processed:value},"PUT");
      }
    }
  });
  const markRead = useTeamAction(async (item:InboxItem) => {
    const team = teamById.get(item.workspace_id);
    if (!team) return;
    const response = await teamFetch(`${teamServer}/api/inbox/${encodeURIComponent(item.id)}/read`, {
      method:"POST",headers:{"X-Workspace-ID":team.id,"X-Workspace-Slug":team.slug},
    });
    if (!response.ok) throw new Error("未能标记为已读");
  });
  const go = (item:InboxItem) => {
    const team = teamById.get(item.workspace_id);
    if (!team) return;
    const target = actionInboxTarget(item,team.slug);
    if (!target) return;
    if (!item.read) markRead.mutate(item);
    if (item.type !== "blueprint_cancellation" && !item.details?.room_id && item.issue_id && team.id===workspace.id) {
      onOpen(item.issue_id,item.details?.comment_id);
    } else {
      navigate(target);
    }
  };
  const queries = processed ? history : active;
  const loading = spaces.isPending || queries.some(query=>query.isPending);
  const error = spaces.error || queries.find(query=>query.error)?.error || action.error || markRead.error;

  return <section className="mw-inbox-page" aria-label="待我处理">
    <header className="mw-inbox-header">
      <div>
        <span className="mw-inbox-kicker"><Inbox size={14}/>跨团队统一行动收件箱 · 一键直达现场</span>
        <h1>待我处理</h1>
        <p>仅汇总 {user.name} 已加入的全部团队中需要你验收、拍板或回复的行动事项；日常进展请前往各团队「最近会话」查看。</p>
      </div>
      <button className="mw-inbox-frame-button" disabled={!count(pendingItems) || action.isPending}
        onClick={()=>action.mutate({items:pendingItems.filter(item=>!selected || item.workspace_id===selected),value:true})}>
        <CheckCheck size={15}/>全部标为已处理
      </button>
    </header>
    <div className="mw-inbox-controls">
      <div role="tablist" aria-label="处理状态">
        <button role="tab" aria-selected={!processed} onClick={()=>setProcessed(false)}>待处理 <b>{count(pendingItems)}</b></button>
        <button role="tab" aria-selected={processed} onClick={()=>setProcessed(true)}>已处理 <b>{count(doneItems)}</b></button>
      </div>
      <div className="mw-inbox-selects">
        <label><Users size={14}/><select aria-label="团队" value={selected} onChange={event=>setTeamId(event.target.value)}>
          <option value="">全部团队（{currentItems.length}）</option>
          {teams.map(team=><option key={team.id} value={team.id}>{team.name}（{count(currentItems,team.id)}）</option>)}
        </select></label>
        <label><Filter size={14}/><select aria-label="事项类型" value={kind} onChange={event=>setKind(event.target.value)}>
          {kinds.map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label><Clock size={14}/><select aria-label="排序和时间范围" value={order} onChange={event=>setOrder(event.target.value)}>
          <option value="newest">最新优先</option><option value="oldest">最早优先</option>
          <option value="day">最近 24 小时</option><option value="week">最近 7 天</option>
        </select></label>
      </div>
    </div>
    <Failure error={error} retry={()=>{
      void spaces.refetch();
      for (const query of queries) void query.refetch();
    }}/>
    <div className="mw-inbox-list" data-mw-module-scroll>
      {rows.map(item=>{
        const d = item.details;
        const view = presentNotice(item, d?.room_title && d.sender_name ? {
          source:d.room_title, actor:d.sender_name, preview:d.message_preview || "",
        } : undefined);
        const category = actionKind(item);
        const target = actionInboxTarget(item,teamById.get(item.workspace_id)!.slug);
        const digest = item.type === "work_patrol_digest";
        return <article key={`${item.workspace_id}:${item.id}`} data-kind={category} data-digest={digest || undefined} data-unread={!item.read && !processed}>
          <div className="mw-inbox-item-body">
            <div className="mw-inbox-item-meta">
              <b>{teamById.get(item.workspace_id)?.name}</b>
              <span className="mw-inbox-item-kind"><view.Icon size={13}/>
                {category==="mention" ? "提及" : category==="mcp" ? "外发审批" : category==="review" ? view.label : category==="patrol" ? "Work 巡检" : view.label}
              </span>
              {view.source && <span>{view.source}</span>}
              <time dateTime={item.created_at}>{stamp.format(new Date(item.created_at))}</time>
              {!item.read && !processed && <i aria-label="未读"/>}
            </div>
            <h3>{view.title}</h3>
            {view.summary && (digest
              ? <CollapsibleMessage content={view.summary} previewHeight={100} images={false}/>
              : <p>{view.summary}</p>)}
            {item.type==="team_mcp_confirmation" && d?.confirmation_id &&
              <TeamMcpConfirmationCard workspaceId={item.workspace_id} userId={user.id} confirmationId={d.confirmation_id}/>}
          </div>
          <div className="mw-inbox-item-actions">
            {item.type!=="team_mcp_confirmation" && <button disabled={action.isPending} onClick={()=>action.mutate({items:[item],value:!processed})}>
              <Check size={14}/>{processed ? "恢复待处理" : "标为已处理"}
            </button>}
            {target && <button className="mw-inbox-go" onClick={()=>go(item)}>直达现场 <ArrowUpRight size={14}/></button>}
          </div>
        </article>;
      })}
      {loading && !rows.length && <p className="mw-inbox-empty" role="status">正在读取待办事项…</p>}
      {!loading && !error && !rows.length && <div className="mw-inbox-empty">
        <Inbox size={30} aria-hidden="true"/>
        <h3>{processed ? "暂无已处理记录" : "当前没有待处理的行动事项"}</h3>
        <p>{processed
          ? "当你完成验收、回复或手动标为已处理后，对应记录会归档在这里方便回看。"
          : "当前筛选条件下没有匹配的待处理事项，可尝试切换筛选条件。"}</p>
      </div>}
    </div>
  </section>;
}
