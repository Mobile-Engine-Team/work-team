import { Clock, Copy, Link, MessageCircle, MoreHorizontal, Paperclip, Pause, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useState, type ReactNode } from "react";
import { z } from "zod";
import type { Issue, Comment } from "@multica/core/types";
import { useTeam, useTeamQuery, useTeamAction, teamApi } from "./client";
import { Action, Failure, Field, Input, Modal, Textarea } from "./ui";
import { teamFetch } from "./request-transport";
import { isArchivedTask } from "./task-history";
import { request, IDSchema } from "../workbench/api";

const RunReceipt = z.object({ id:z.string(), status:z.enum(["queued","failed"]), task_id:z.string().optional(), reason:z.string().optional() });
export function requestIssueRun(workspace:string, issue:string, key:string, source?:string) {
  return request(workspace,"/issues/"+issue+"/followup",RunReceipt,{ action:"run", id:key, source_task_id:source });
}

const CommentReceipt = IDSchema.extend({
  trigger_outcomes: z.array(z.object({ target_id: z.string(), status: z.string(), reason_code: z.string() })).default([]),
});

export async function saveTaskComment(workspace:string, path:string, method:"POST"|"PUT", body:Record<string,unknown>) {
  // New comments may start a run via explicit @agent/@squad, or via server-side
  // reply-to-agent routing when parent_id points at an agent comment. Edits must
  // not re-run the original request; suppress_run is ignored by CreateComment.
  const explicit = method === "POST" && typeof body.content === "string" &&
    /\[@?[^\n]+?\]\(mention:\/\/(?:agent|squad)\/[0-9a-f-]{36}\)/i.test(body.content);
  const response=await teamFetch(location.origin+"/api/"+path,{
    method,headers:{"X-Workspace-ID":workspace,"Content-Type":"application/json"},body:JSON.stringify({...body,suppress_run:!explicit})
  });
  if (!response.ok) {
    const detail=await response.json().catch(()=>null);
    throw Error(typeof detail?.error==="string"?detail.error:"评论保存失败（"+response.status+"）");
  }
  return CommentReceipt.parse(await response.json());
}

export function CommentActions({ comment: c, onReply, children }: {
  comment: Comment; onReply: () => void; children: ReactNode;
}) {
  const { user, workspace } = useTeam();
  const [panel, setPanel] = useState<"edit" | "delete" | null>(null);
  const [body, setBody] = useState(c.content);
  const [base, setBase] = useState(c);
  const own = c.author_type === "member" && c.author_id === user.id;
  const likes = c.reactions.filter((r) => r.emoji === "👍");
  const liked = likes.some((r) => r.actor_type === "member" && r.actor_id === user.id);
  const act = useTeamAction(async (action: "copy" | "edit" | "delete" | "like") => {
    if (action === "copy") await navigator.clipboard.writeText(c.content);
    if (action === "edit")
      await saveTaskComment(workspace.id, "comments/" + c.id, "PUT", {
        content: body.trim(), content_base: base.content, expected_revision: base.revision,
      });
    if (action === "delete") await teamApi.deleteComment(c.id, { keepReplies: true });
    if (action === "like") {
      if (liked) await teamApi.removeReaction(c.id, "👍");
      else await teamApi.addReaction(c.id, "👍");
    }
    setPanel(null);
  });
  const cancel = () => { act.reset(); setPanel(null); };
  if (panel === "delete") return <>
    <div className="v3-comment-delete" role="group" aria-label="删除评论">
      <span>删除这条评论？{c.parent_id === null && <small>已有回复将保留</small>}</span>
      <Action disabled={act.isPending} onClick={cancel}>取消</Action>
      <Action disabled={act.isPending} onClick={() => act.mutate("delete")}>删除评论</Action>
    </div>
    <Failure error={act.error} />
  </>;
  return <>
    {panel === "edit" ? <div className="v3-comment-inline-edit">
      <Textarea aria-label="编辑评论" autoFocus value={body} disabled={act.isPending}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && !act.isPending) { e.stopPropagation(); cancel(); } }}/>
      <div>
        <Action disabled={act.isPending} onClick={cancel}>取消</Action>
        <Action primary disabled={act.isPending || !body.trim()} onClick={() => act.mutate("edit")}>保存</Action>
      </div>
    </div> : children}
    <div className="v3-comment-affordances">
      <button type="button" className="v3-comment-reply" onClick={onReply}><MessageCircle size={13}/>回复</button>
      <button type="button" className="v3-comment-like" aria-label={liked ? "取消点赞" : "点赞评论"}
        aria-pressed={liked} disabled={act.isPending} onClick={() => act.mutate("like")}>
        <span aria-hidden="true">👍</span>{likes.length > 0 && <small>{likes.length}</small>}
      </button>
    </div>
    {!panel && <DropdownMenu>
      <DropdownMenuTrigger disabled={act.isPending} render={<button type="button" className="v3-comment-more" aria-label="评论操作"/>}>
        <MoreHorizontal size={17}/>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {own && <DropdownMenuItem onClick={() => { act.reset(); setBase(c); setBody(c.content); setPanel("edit"); }}><Pencil size={14}/>编辑评论</DropdownMenuItem>}
        <DropdownMenuItem onClick={() => act.mutate("copy")}><Copy size={14}/>复制文本</DropdownMenuItem>
        {own && <DropdownMenuItem variant="destructive" onClick={() => { act.reset(); setPanel("delete"); }}><Trash2 size={14}/>删除评论</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>}
    <Failure error={act.error} />
  </>;
}

const invalidLink = "请输入有效的 HTTP 或 HTTPS 链接";

const Follow = z.object({
  links: z.array(z.object({ id: z.string(), url: z.string(), title:z.string().optional() })),
  requests: z.array(RunReceipt.extend({created_at:z.string()})).default([]),
  reminders: z.array(
    z.object({
      id: z.string(),
      scheduled_at: z.string(),
      instruction: z.string(),
      status: z.string(),
    }),
  ),
});
const followupPath = (id: string, archived: boolean) => (archived ? "/task-history/" : "/issues/") + id + "/followup";
function useIssueFollowup(issueId: string, archived = false) {
  const {workspace, user} = useTeam();
  return useTeamQuery(["issue-followup", issueId, user.id, archived], () =>
    request(workspace.id, followupPath(issueId, archived), Follow)
  );
}

export function IssueRunHistory({issueId, canRun, onRetry}: {issueId:string; canRun:boolean; onRetry:()=>void}) {
  const history = useIssueFollowup(issueId);
  if (!history.data?.requests.length) return <Failure error={history.error}/>;
  return <section className="v3-run-receipts" aria-label="我的执行请求">
    <h3>我的执行请求</h3>
    {history.data.requests.map(r => <article key={r.id}>
      <strong>{r.status === "queued" ? "已加入执行队列" : "入队失败"}</strong>
      <time dateTime={r.created_at}>{new Date(r.created_at).toLocaleString()}</time>
      <small>请求编号 {r.id}</small>
      {r.task_id && <small>队列编号 {r.task_id}</small>}
      {r.reason && <p>{r.reason}</p>}
      {r.status === "failed" && canRun && <Action size="sm" onClick={onRetry}>重试执行</Action>}
    </article>)}
    <Failure error={history.error}/>
  </section>;
}

const followupTime = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});

function FollowupRow({ kind, at, instruction, label, active, toggle, remove, pending }: {
  kind: string;
  at?: string | null;
  instruction: string;
  label?: string;
  active: boolean;
  toggle?: () => void;
  remove: () => void;
  pending: boolean;
}) {
  const time = at ? new Date(at) : null;
  const title = time && Number.isFinite(time.getTime()) ? followupTime.format(time) : kind;
  return <article className="v3-wakeup">
    <Clock size={15} aria-hidden="true"/>
    <div>
      {time && Number.isFinite(time.getTime()) ? <time dateTime={at!} title={time.toLocaleString()}>{title}</time> : <strong>{title}</strong>}
      <small>{kind}{label && ` · ${label}`}{instruction && ` · ${instruction}`}</small>
    </div>
    <DropdownMenu>
      <DropdownMenuTrigger disabled={pending} render={<button type="button" className="v3-inspector-icon" aria-label={`${kind}操作：${instruction || title}`}/>}>
        <MoreHorizontal size={15}/>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {toggle && <DropdownMenuItem onClick={toggle}>{active ? <Pause size={15}/> : <Play size={15}/>} {active ? `暂停${kind}` : `恢复${kind}`}</DropdownMenuItem>}
        <DropdownMenuItem variant="destructive" onClick={remove}><Trash2 size={15}/> 删除{kind}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </article>;
}

export function IssueFollowup({ issue, part, onAttach, attaching, activePanel, onPanelChange }: {
  issue: Issue; part: "links" | "actions"; onAttach?: () => void; attaching?: boolean;
  activePanel?: string; onPanelChange?: (panel: string) => void;
}) {
  const { workspace } = useTeam(), archived = isArchivedTask(issue), path = followupPath(issue.id, archived);
  const q = useIssueFollowup(issue.id, archived);
  const wakes = useTeamQuery(["issue-wakeups", issue.id], () =>
    teamApi.listIssueWakeups(issue.id), part === "actions" && !archived,
  );
  const squads = useTeamQuery(
    ["squads"],
    () => teamApi.listSquads(),
    issue.assignee_type === "squad",
  );
  const agent =
    issue.assignee_type === "agent"
      ? issue.assignee_id
      : issue.assignee_type === "squad"
        ? squads.data?.find((s) => s.id === issue.assignee_id)?.leader_id
        : null;
  const [localPanel, setLocalPanel] = useState("");
  const panel = activePanel ?? localPanel;
  const setPanel = onPanelChange ?? setLocalPanel;
  const [url, setUrl] = useState(""),
    [wakeTarget, setWakeTarget] = useState<"schedule" | "wake">("schedule"),
    [linkTitle,setLinkTitle] = useState(""),
    [at, setAt] = useState(""),
    [note, setNote] = useState(""),
    [target, setTarget] = useState(""),
    [key, setKey] = useState(() => crypto.randomUUID());
  const act = useTeamAction(
    async ({ action, id }: { action: string; id?: string }) => {
      if (action === "wake") {
        if (!agent) throw Error("请选择智能体负责人");
        const when = new Date(at);
        if (!(when.getTime() > Date.now())) throw Error("请选择将来的时间");
        await teamApi.createIssueWakeup(issue.id, {
          agent_id: agent,
          instruction: note.trim(),
          kind: "at",
          at: when.toISOString(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
      } else if (action === "run") {
        if (!agent) throw Error("任务没有智能体负责人");
        const result=await requestIssueRun(workspace.id,issue.id,key);
        if(result.status==="failed"){setKey(crypto.randomUUID());await q.refetch();throw Error(result.reason || "执行请求失败");}
      } else if (action === "disableWake")
        await teamApi.disableIssueWakeup(issue.id, id!);
      else if (action === "enableWake")
        await teamApi.enableIssueWakeup(issue.id, id!, {
          revision: wakes.data?.find((w) => w.id === id)?.revision || 0,
        });
      else if (action === "deleteWake")
        await teamApi.deleteIssueWakeup(issue.id, id!);
      else {
        const data: Record<string, unknown> = { action, id: id || key };
        if (action === "schedule") {
          const when = new Date(at);
          if (!(when.getTime() > Date.now())) throw Error("请选择将来的时间");
          data.at = when.toISOString();
          data.instruction = note;
        }
        if (action === "link") {
          let target: URL;
          try {
            target = new URL(url.trim());
          } catch {
            throw Error(invalidLink);
          }
          if (!["http:","https:"].includes(target.protocol) || target.username || target.password)
            throw Error(invalidLink);
          data.url = target.href;
          data.title = linkTitle.trim();
        }
        await request(workspace.id, path, IDSchema, data);
      }
      setPanel("");
      setKey(crypto.randomUUID());
      setNote("");
      setAt("");
      setWakeTarget("schedule");
      setUrl("");
    },
  );
  const openSchedule = () => {
    act.reset();
    setAt("");
    setNote("");
    setWakeTarget("schedule");
    setPanel("schedule");
  };
  const openRemoval = (id: string, action: "delete" | "deleteWake") => {
    act.reset();
    setTarget(id);
    setPanel(action);
  };
  return (
    <section className={part === "links" ? "team-settings-section" : "v3-followup-actions"}>
      {part==="links" && <div className="v3-issue-links">
      <div className="v3-description-tools">
        {onAttach && <button type="button" title="添加任务附件" aria-label="添加任务附件"
          disabled={attaching} onClick={onAttach}><Paperclip size={14}/></button>}
        <button type="button" title="添加任务链接" aria-label="添加任务链接" onClick={() => {act.reset();setUrl("");setLinkTitle("");setPanel("link");}}><Link size={14}/></button>
      </div>
      {q.data?.links.map((l) => (
        <div key={l.id}>
          <a href={l.url} title={l.url} target="_blank" rel="noreferrer">
            {l.title || new URL(l.url).hostname}
          </a>
          <Action aria-label={"移除链接 " + (l.title || new URL(l.url).hostname)}
            onClick={() => {
              act.reset();
              setTarget(l.id);
              setPanel("unlink");
            }}
          >
            移除
          </Action>
        </div>
      ))}
      </div>}
      {part === "actions" && <>
        <header className="v3-inspector-section-heading">
          <h2>唤醒 <small>{q.data && wakes.data ? q.data.reminders.length + wakes.data.length : "—"}</small></h2>
          <button type="button" className="v3-inspector-icon" aria-label="添加唤醒" disabled={act.isPending} onClick={openSchedule}><Plus size={15}/></button>
        </header>
        {q.data?.reminders.map((r) => <FollowupRow key={r.id} kind="提醒" at={r.scheduled_at}
          instruction={r.instruction} label={r.status === "paused" ? "已暂停" : r.status === "delivered" ? "已送达" : undefined}
          active={r.status === "scheduled"} pending={act.isPending}
          toggle={r.status === "delivered" ? undefined : () => act.mutate({ action: r.status === "scheduled" ? "pause" : "resume", id: r.id })}
          remove={() => openRemoval(r.id, "delete")}/>)}
        {wakes.data?.map((w) => <FollowupRow key={w.id} kind="唤醒" at={w.next_fire_at}
          instruction={w.instruction} label={[w.agent_name, w.last_error || (!w.enabled ? "已暂停" : "")].filter(Boolean).join(" · ")}
          active={w.enabled} pending={act.isPending}
          toggle={() => act.mutate({ action: w.enabled ? "disableWake" : "enableWake", id: w.id })}
          remove={() => openRemoval(w.id, "deleteWake")}/>)}
      </>}
      <Failure error={q.error || (part === "actions" ? wakes.error : undefined) || (!panel ? act.error : undefined)} />
      {panel && (
        <Modal
          title={
            panel === "link"
              ? "关联链接"
              : panel === "schedule"
                ? "添加唤醒"
                : panel === "run"
                    ? "请求智能体执行"
                    : panel === "delete" ? "删除提醒"
                      : panel === "deleteWake" ? "删除唤醒" : "移除任务链接"
          }
          className="v3-detail-dialog"
          onClose={() => { if (!act.isPending) { act.reset(); setPanel(""); setWakeTarget("schedule"); } }}
        >
          {panel === "link" && (
            <><Field label="名称"><Input aria-label="链接名称" value={linkTitle} onChange={e=>setLinkTitle(e.target.value)} placeholder="Pull Request 或相关资源"/></Field>
            <Field label="URL">
              <Input aria-label="链接地址" type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://"
              />
            </Field></>
          )}
          {panel === "unlink" && <p>移除「{q.data?.links.find(l=>l.id===target)?.title || q.data?.links.find(l=>l.id===target)?.url}」的引用？</p>}
          {panel === "delete" && <p>删除这条提醒后，不再向你发送提醒。</p>}
          {panel === "deleteWake" && <p>删除这条规则后，不再按该规则唤醒智能体。</p>}
          {panel === "run" && <p>提交后会创建执行请求。是否开始及执行结果以实际执行记录为准。</p>}
          {panel === "schedule" && (
            <>
              <Field label="时间">
                <Input
                  type="datetime-local"
                  aria-label="唤醒时间"
                  value={at}
                  onChange={(e) => setAt(e.target.value)}
                />
              </Field>
              <Field label="提醒内容">
                <Textarea
                  aria-label="唤醒提醒内容"
                  placeholder="唤醒时需要关注什么？"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </Field>
              {agent && <Field label="唤醒方式">
                <select className="v3-wake-target" value={wakeTarget} onChange={(e) => setWakeTarget(e.target.value === "wake" ? "wake" : "schedule")}>
                  <option value="schedule">提醒我</option>
                  <option value="wake">唤醒智能体负责人</option>
                </select>
              </Field>}
              <p className="v3-followup-help">{agent && wakeTarget === "wake" ? "届时将请求智能体执行，结果可在任务动态中查看。" : "到时将在你的通知中心发送提醒。"}</p>
            </>
          )}
          <Failure error={act.error} message={panel === "run" || act.error?.message === invalidLink || act.error?.message === "请选择将来的时间" ? act.error?.message : undefined}/>
          <div className="v3-detail-dialog-actions">
            <Action disabled={act.isPending} onClick={() => { act.reset(); setPanel(""); setWakeTarget("schedule"); }}>取消</Action>
            <Action primary
              disabled={
                act.isPending ||
                (panel === "link" && !url.trim()) ||
                (panel === "schedule" && (!at || !note.trim()))
              }
              onClick={() =>
                act.mutate({
                  action: panel === "schedule" && agent ? wakeTarget : panel,
                  id: ["delete", "deleteWake", "unlink"].includes(panel)
                    ? target
                    : undefined,
                })
              }
            >
              {panel === "link" || panel === "schedule" ? "保存" : panel === "unlink" ? "移除链接" : panel === "delete" || panel === "deleteWake" ? "确认删除" : "确认"}
            </Action>
          </div>
        </Modal>
      )}
    </section>
  );
}
