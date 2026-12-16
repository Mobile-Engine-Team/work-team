import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Bell, BellOff, Clock, LockKeyhole, MessageSquare, Radar, Sparkles, UserPlus, X, Zap } from "lucide-react";
import { z } from "zod";
import { request } from "../workbench/api";
import { useTeam } from "./client";
import { Action, Failure, Modal } from "./ui";
import { actionInboxKey, actionInboxTarget, useActionInbox, type ActionInboxItem } from "./action-inbox";

const policySchema = z.object({
  enabled: z.boolean(),
  help: z.boolean(),
  sync: z.boolean(),
  digest: z.boolean(),
});
const muteSchema = z.object({muted:z.boolean()});
const findingsSchema = z.record(z.string(), z.string());
const syncFindingSchema = z.object({
  id:z.string(), sourceId:z.string(), issueId:z.string(), issueTitle:z.string(),
  owner:z.string(), ownerId:z.string(), conclusion:z.string(), canApply:z.boolean(), leadPresent:z.boolean(),
});
type SyncFinding = z.infer<typeof syncFindingSchema>;
type Policy = z.infer<typeof policySchema>;
type Scope = "room" | "issue";

function useWorkPatrolPolicy() {
  const {workspace,user} = useTeam();
  const client = useQueryClient();
  const queryKey = ["team",workspace.id,"work-patrol",user.id];
  const policy = useQuery({
    queryKey,
    queryFn: () => request(workspace.id,"/work-patrol",policySchema),
  });
  const save = useMutation({
    mutationFn: (changes:Partial<Policy>) => request(workspace.id,"/work-patrol",policySchema,changes,"PUT"),
    onSuccess: value => {
      client.setQueryData(queryKey,value);
      return Promise.all([
        client.invalidateQueries({queryKey,type:"active"}),
        client.invalidateQueries({queryKey:actionInboxKey(user.id,workspace.id,false)}),
      ]);
    },
  });
  return {policy, save};
}

export function WorkPatrolSettings({manage}: {manage:boolean}) {
  const {policy, save} = useWorkPatrolPolicy();
  const disabled = !manage || !policy.data || save.isPending;
  const enabled = policy.data?.enabled ?? false;
  return <div id="work-patrol-settings" className="v4-patrol-settings">
    <dt>提醒与主动巡检</dt>
    <dd>
      <article className="v4-patrol-system">
        <header>
          <strong><Zap size={13}/>基础系统提醒</strong>
          <small>始终开启</small>
        </header>
        <p>被 @ 提及、任务待验收、审批确认、前置任务就绪、逾期催办与设备离线异常提醒始终生效，不受智能巡检开关影响。</p>
      </article>
      <article>
        <header>
          <strong><Sparkles size={13}/>Work 智能主动巡检</strong>
          <button type="button" role="switch" aria-label="切换 Work 智能主动巡检总开关"
            aria-checked={enabled} disabled={disabled}
            onClick={() => save.mutate({enabled:!enabled})}>
            {policy.data ? (enabled ? "总开关：已开启" : "总开关：已关闭") : "读取巡检配置"}
          </button>
        </header>
        <p>开启后，云端 Work 会在合适时机主动识别群内求助、任务变动与项目风险（会产生智能体调用额度消耗）；支持按单群或单任务单独静音。</p>
        <div className="v4-patrol-options" data-inactive={!enabled}>
          <label>
            <span><strong>群内求助无人响应时提醒</strong><small>群聊与任务评论区长时间无人回复的求助，自动给出初步参考建议并轻提醒群内协作者</small></span>
            <input type="checkbox" checked={policy.data?.help ?? false} disabled={disabled || !enabled}
              onChange={event => save.mutate({help:event.target.checked})}/>
          </label>
          <label>
            <span><strong>群聊结论同步任务建议</strong><small>识别与关联任务相关的新结论并提示同步；若任务负责人不在群内，不会向群外发送本群消息摘要</small></span>
            <input type="checkbox" checked={policy.data?.sync ?? false} disabled={disabled || !enabled}
              onChange={event => save.mutate({sync:event.target.checked})}/>
          </label>
          <label>
            <span><strong>定时团队风险早报</strong><small>仅汇总团队公开项目、任务与交付进展，不读取任何群聊对话内容</small></span>
            <input type="checkbox" checked={policy.data?.digest ?? false} disabled={disabled || !enabled}
              onChange={event => save.mutate({digest:event.target.checked})}/>
          </label>
        </div>
      </article>
      <Failure error={policy.error || save.error}/>
    </dd>
  </div>;
}

function useWorkPatrolMute(kind:Scope,id:string,enabled:boolean) {
  const {workspace,user} = useTeam();
  const client = useQueryClient();
  const base = `/work-patrol/${kind}/${id}`;
  const key = ["team",workspace.id,"work-patrol",user.id,kind,id];
  const mute = useQuery({queryKey:key,enabled:enabled && !!id,queryFn:()=>request(workspace.id,base,muteSchema)});
  const setMute = useMutation({
    mutationFn: (muted:boolean) => request(workspace.id,base,muteSchema,{muted},"PUT"),
    onSuccess: value => {
      client.setQueryData(key,value);
      return client.invalidateQueries({queryKey:actionInboxKey(user.id,workspace.id,false)});
    },
  });
  return {base, key, mute, setMute};
}

export function useWorkPatrolScope(kind:Scope,id:string,enabled=true) {
  const {workspace,user} = useTeam();
  const client = useQueryClient();
  const {base, key, mute, setMute} = useWorkPatrolMute(kind,id,enabled);
  const findings = useQuery({
    queryKey:[...key,"findings"], enabled:enabled && !!id && mute.data?.muted===false,
    queryFn:()=>request(workspace.id,base+"/findings",findingsSchema),
    refetchInterval:15000,
  });
  const sync = useQuery({
    queryKey:[...key,"sync"], enabled:kind==="room" && enabled && !!id && mute.data?.muted===false,
    queryFn:()=>request(workspace.id,base+"/sync",z.array(syncFindingSchema)),
    refetchInterval:15000,
  });
  const dismiss = useMutation({
    mutationFn: (source:string) => request(workspace.id,`${base}/findings/${source}`,z.object({ok:z.literal(true)}),undefined,"DELETE"),
    onSuccess: () => Promise.all([
      client.invalidateQueries({queryKey:[...key,"findings"]}),
      client.invalidateQueries({queryKey:actionInboxKey(user.id,workspace.id,false)}),
    ]),
  });
  return {
    findings: !mute.data?.muted ? findings.data : undefined,
    sync: mute.data?.muted === false ? sync.data : undefined,
    dismiss,
    control: enabled ? <button type="button" className="v4-patrol-toggle" data-guide-target="active-mode" aria-pressed={mute.data?.muted} disabled={!mute.data || setMute.isPending}
      onClick={()=>setMute.mutate(!mute.data?.muted)}><Bell size={14}/>{kind==="room" ? (mute.data?.muted ? "巡检：关" : "巡检：开") : (mute.data ? mute.data.muted ? "巡检已静音" : "巡检已开启" : "巡检提醒")}</button> : null,
    error: mute.error || setMute.error || findings.error || sync.error || dismiss.error,
  };
}

export function WorkHelpFinding({analysis,onDismiss}: {analysis:string;onDismiss:()=>void}) {
  return <details className="v4-help-finding">
    <summary><Sparkles size={14}/>Work 主动兜底 · 初步分析</summary>
    <p>{analysis}</p>
    <button type="button" onClick={onDismiss}>非求助 / 忽略</button>
  </details>;
}


export function WorkSyncFinding({roomId, finding, inviteEmail, onInvited}: {
  roomId:string; finding:SyncFinding; inviteEmail?:string; onInvited:()=>Promise<unknown>;
}) {
  const {workspace,user} = useTeam();
  const client = useQueryClient();
  const [draft,setDraft] = useState<string | null>(null);
  const [invite,setInvite] = useState<{requestId:string; body:string} | null>(null);
  const base = `/work-patrol/room/${roomId}/sync/${finding.id}`;
  const refresh = () => Promise.all([
    client.invalidateQueries({queryKey:["team",workspace.id]}),
    client.invalidateQueries({queryKey:actionInboxKey(user.id,workspace.id,false)}),
  ]);
  const save = useMutation({
    mutationFn: (conclusion:string) => request(workspace.id,base,z.object({commentId:z.string()}),{conclusion},"POST"),
    onSuccess: async () => {setDraft(null); await refresh();},
  });
  const dismiss = useMutation({
    mutationFn: () => request(workspace.id,base,z.object({ok:z.literal(true)}),undefined,"DELETE"),
    onSuccess: refresh,
  });
  const bring = useMutation({
    mutationFn: ({requestId,body}: {requestId:string;body:string}) => request(workspace.id,`/rooms/${roomId}/messages`,z.object({id:z.string()}),{
      request_id:requestId,content:body,invite_members:[finding.ownerId],
    }),
    onSuccess: async () => {
      setInvite(null);
      await onInvited();
      await refresh();
    },
  });
  const taskUrl = `/team/${workspace.slug}/issue/${finding.issueId}`;
  return <div className="v4-sync-finding">
    <span className="v4-sync-label"><LockKeyhole size={12}/>Work 同步建议</span>
    {!finding.leadPresent ? <>
      <p>识别到与任务「<strong>{finding.issueTitle}</strong>」相关的新结论。当前任务负责人 <strong>{finding.owner}</strong> 不在本群。为保护本群对话隐私，可邀请负责人入群确认，或前往任务评论区沟通。</p>
      {inviteEmail && <small>提示：拉入后 {finding.owner} 将可查看本群历史记录并收到前序背景摘要。</small>}
    </> : <p>任务「<strong>{finding.issueTitle}</strong>」有一项待同步的新结论。{finding.conclusion}</p>}
    <div className="v4-sync-actions">
      {!finding.leadPresent && inviteEmail && <button className="v4-sync-primary" type="button" onClick={()=>{
        bring.reset();
        setInvite({requestId:crypto.randomUUID(),body:`@${inviteEmail} 前序背景摘要 · ${finding.issueTitle}
${finding.conclusion}`});
      }}><UserPlus size={14}/>拉入并确认</button>}
      {!finding.leadPresent && <Link className="v4-sync-secondary" to={taskUrl}><MessageSquare size={14}/>去任务评论区联系</Link>}
      {finding.canApply && <button className="v4-sync-primary" type="button" onClick={()=>{
        save.reset(); setDraft(finding.conclusion);
      }}>同步到任务</button>}
      <button type="button" className="v4-sync-ignore" disabled={dismiss.isPending} onClick={()=>dismiss.mutate()}>忽略</button>
    </div>
    <Failure error={dismiss.error}/>
    {invite && <Modal title="确认拉入任务负责人" onClose={()=>{if(!bring.isPending)setInvite(null);}}>
      <p>{finding.owner} 加入后可查看本群的完整历史消息与附件。请核对将随邀请发送的前序背景摘要。</p>
      <blockquote>{finding.conclusion}</blockquote>
      <div className="team-actions">
        <Action disabled={bring.isPending} onClick={()=>setInvite(null)}>取消</Action>
        <Action primary disabled={bring.isPending || finding.leadPresent} onClick={()=>bring.mutate(invite)}>确认拉入</Action>
      </div>
      <Failure error={bring.error}/>
    </Modal>}
    {draft !== null && <Modal title="确认同步到任务" onClose={()=>{if(!save.isPending)setDraft(null);}}>
      <label className="team-field">以下内容将作为公开任务评论，团队成员可见。
        <textarea value={draft} maxLength={1000} onChange={event=>setDraft(event.target.value)}/>
      </label>
      <div className="team-actions">
        <Action disabled={save.isPending} onClick={()=>setDraft(null)}>取消</Action>
        <Action primary disabled={!draft.trim() || save.isPending} onClick={()=>save.mutate(draft)}>确认同步</Action>
      </div>
      <Failure error={save.error}/>
    </Modal>}
  </div>;
}

const timeReminders = new Set([
  "due_soon", "overdue", "issue_stalled", "review_requested", "review_overdue",
  "delivery_supplement", "blueprint_prerequisite_review", "blueprint_start_overdue",
]);
const patrolOption = {
  work_patrol_help: "help",
  work_patrol_sync: "sync",
  work_patrol_digest: "digest",
} as const;

function PatrolClue({item, onInbox}: {item:ActionInboxItem; onInbox:()=>void}) {
  const {workspace} = useTeam();
  const kind = String(item.type);
  const roomId = item.details?.room_id;
  const source = item.details?.room_title;
  const isHelp = kind === "work_patrol_help";
  const isPatrol = kind.startsWith("work_patrol_");
  const {mute, setMute} = useWorkPatrolMute("room",roomId || "",!!roomId);
  const label = isHelp ? (roomId ? "群聊卡点求助" : "任务评论求助")
    : kind === "work_patrol_sync" ? "群聊结论待同步"
    : isPatrol ? "团队风险早报" : "临期与待拍板提醒";
  const title = isHelp && source ? `「${source}」有同事提问尚未收到回复，建议及时确认`
    : isHelp ? item.body || item.title : item.title;
  const href = actionInboxTarget(item,workspace.slug);
  return <article className="v4-patrol-clue" data-tone={isPatrol ? "patrol" : "time"}>
    <header>
      <span>{isPatrol ? <MessageSquare size={12}/> : <Clock size={12}/>} {label}</span>
      {roomId ? <button type="button" disabled={!mute.data || setMute.isPending}
        onClick={()=>setMute.mutate(!mute.data?.muted)}><BellOff size={12}/>{mute.data?.muted ? "取消静音" : "本群静音"}</button>
        : <small>{workspace.name}</small>}
    </header>
    <strong>{title}</strong>
    {source && <p>来源群聊：{source}</p>}
    {!isHelp && item.body && <p>{item.body}</p>}
    {href ? <Link to={href}>{roomId ? "前往群聊介入" : "查看任务"} →</Link>
      : <button type="button" className="v4-patrol-source" onClick={onInbox}>查看提醒 →</button>}
    <Failure error={mute.error || setMute.error}/>
  </article>;
}

export function WorkPatrolPanel({manage, onSettings, onInbox}: {
  manage:boolean; onSettings:()=>void; onInbox:()=>void;
}) {
  const {workspace,user} = useTeam();
  const {key:locationKey} = useLocation();
  const [openAt,setOpenAt] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const expanded = openAt === locationKey;
  const {policy,save} = useWorkPatrolPolicy();
  const [inbox] = useActionInbox(user.id,[workspace]);
  const close = () => {setOpenAt(null); trigger.current?.focus();};
  useEffect(()=>{
    if (!expanded) return;
    const onKey = (event:KeyboardEvent) => {
      if(event.key === "Escape"){setOpenAt(null); trigger.current?.focus();}
    };
    document.addEventListener("keydown",onKey);
    return ()=>document.removeEventListener("keydown",onKey);
  },[expanded]);
  const enabled = policy.data?.enabled ?? false;
  const clues = inbox?.isError ? [] : (inbox?.data || []).filter(item=>{
    const type = item.type;
    const option = Object.hasOwn(patrolOption,type) ? patrolOption[type as keyof typeof patrolOption] : undefined;
    return item.workspace_id === workspace.id && (timeReminders.has(type) ||
      (enabled && option !== undefined && policy.data?.[option]));
  });
  return <div className="v4-patrol-widget">
    <button ref={trigger} type="button" className="v3-work-reminder v4-patrol-shortcut"
      data-guide-target="work-suggestion" data-offer="true" aria-expanded={expanded}
      aria-controls={expanded ? "work-patrol-panel" : undefined}
      onClick={()=>setOpenAt(expanded ? null : locationKey)}>
      <span className="v3-reminder-icon"><Radar size={17}/></span>
      <span className="v4-patrol-preview-label">主动巡检</span>
      {clues.length > 0 && <b>{clues.length} 条新发现</b>}
    </button>
    {expanded && <aside id="work-patrol-panel" className="v4-patrol-panel" aria-label="团队助手 · 主动巡检">
      <header>
        <span><Sparkles size={13}/>团队助手 · 主动巡检</span>
        <div>
          <button className="v4-patrol-status" type="button" role="switch" aria-label="Work 智能主动巡检"
            aria-checked={enabled} disabled={!manage || !policy.data || save.isPending}
            onClick={()=>save.mutate({enabled:!enabled})}>{policy.isPending ? "读取巡检配置" : policy.isError ? "巡检状态不可用" : enabled ? "巡检已开启" : "巡检已关闭"}</button>
          <button type="button" className="v4-patrol-close" aria-label="收起主动巡检" onClick={close}><X size={15}/></button>
        </div>
      </header>
      <Failure error={policy.error || inbox?.error || save.error}/>
      <div className="v4-patrol-clues">
        {clues.map(item=><PatrolClue key={item.id} item={item} onInbox={onInbox}/>)}
        {!clues.length && !inbox?.isError && <p role="status">{inbox?.isPending ? "正在读取巡检提醒…" : "暂无待处理的巡检提醒"}</p>}
      </div>
      <footer>
        <span>支持按团队开关或按单群静音</span>
        <div>
          <button type="button" onClick={onSettings}>巡检设置</button>
          <button type="button" onClick={onInbox}>待我处理 <ArrowUpRight size={13}/></button>
        </div>
      </footer>
    </aside>}
  </div>;
}
