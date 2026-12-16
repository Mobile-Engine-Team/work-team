import {CommentActions,saveTaskComment} from "./issue-followup";
import {prepareMentionAgents,commentMentionTargets,dispatchReason} from "./mention-runtime";
import { MemberExecutions,CommentExecution } from "./member-executions";
import { isRecoveryNotice, waitingAtEvaluation } from "./timeline-presentation";
import { runFailureHint, failureForEntry } from "./model-auth";
import { CollapsibleMessage } from "./collapsible-message";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { AtSign, ArrowUp, Send, CornerDownRight, X, Bot } from "../icons";
import { SIDECHAT_FILL_COMMENT } from "./sidechat-actions";
import type {
  Issue,
  TimelineEntry,
  Attachment,
  AgentTask,
} from "@multica/core/types";
import { teamApi, text, useTeam, useTeamQuery, useTeamAction } from "./client";
import { MentionEditor, type MentionEditorHandle } from "./mention-editor";
import { ComposerEmojiButton, isEmojiStickerMessage } from "./emoji-picker";
import { excerpt, locate } from "./relations";
import { EventSummary } from "./event-summary";
import { Action, Avatar, Empty, Failure, Modal } from "./ui";
import { archiveAgentRuns, archivedTaskFile, historyAttachment, isArchivedTask, postHistoryComment, retryHistoryCommentAgent } from "./task-history";
import { UploadFiles, FileButton } from "./task-files";
import type { useTeamPeople } from "./tasks";
import { WorkHelpFinding, type useWorkPatrolScope } from "./work-patrol";
const taskTimelineDate = new Intl.DateTimeFormat("zh-CN", {month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23"});

export function TimelineComposer({
  issue,
  entries,
  people,
  runs,
  heading, children, subscription, fileInput, taskReferences, onOpenTask, sections, activityContext, linkedActivityCount = 0, sectionId = "activity", onSectionChange, patrol,
}: {
  heading?: string;
  taskReferences?: Issue[];
  onOpenTask?: (issue: Issue) => void;
  children?: ReactNode;
  subscription?: ReactNode;
  activityContext?: ReactNode;
  linkedActivityCount?: number;
  sections?: {id:string; title:string; count?:number; body:ReactNode}[];
  sectionId?: string;
  onSectionChange?: (id: string) => void;
  patrol?: ReturnType<typeof useWorkPatrolScope>;
  fileInput?: RefObject<HTMLInputElement | null>;
  issue: Issue;
  entries: TimelineEntry[];
  runs: AgentTask[];
  people: ReturnType<typeof useTeamPeople>;
}) {
  const activityCount = entries.length + linkedActivityCount;
  const detail = Boolean(children);
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const floors = new Map(entries.filter(entry => entry.type === "comment").map((entry, index) => [entry.id, index + 1]));
  const floorLabel = (id: string) => floors.has(id) ? `${floors.get(id)}楼` : "";

  const { workspace, user } = useTeam();
  const archived = isArchivedTask(issue);
  const commentRows = useTeamQuery(["issue-comments",issue.id],()=>teamApi.listComments(issue.id), !archived);
  const retryAgent=useTeamAction((id:string)=>retryHistoryCommentAgent(workspace.id,issue.id,id));
  const staged = useRef(new Map<string, File>());
  const timelineScroll = useRef<HTMLDivElement>(null);
  const postedComment = useRef<string | null>(null);
  const [draft, setDraft] = useState("");
  const [reply, setReply] = useState<TimelineEntry | null>(null);
  const replyId = reply?.id;
  useLayoutEffect(() => {
    if (!detail || !replyId) return;
    const scroll = timelineScroll.current;
    const target = document.getElementById(`comment-${replyId}`);
    if (scroll?.contains(target)) {
      target?.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, [detail, replyId]);
  const [menu, setMenu] = useState(false);
  const [mentionQuery,setMentionQuery] = useState("");
  const [activeMention, setActiveMention] = useState(0);
  const mentionList = useRef<HTMLDivElement>(null);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const editor = useRef<MentionEditorHandle>(null);
  const sending = useRef(false);
  const requestID = useRef(crypto.randomUUID());
  const requestPayload = useRef("");
  const send = useTeamAction(async () => {
    if (sending.current) return;
    sending.current = true;
    const payload = JSON.stringify([
      draft,
      reply?.id,
      files.map((f) => f.id),
    ]);
    if (requestPayload.current && requestPayload.current !== payload)
      requestID.current = crypto.randomUUID();
    requestPayload.current = payload;
    try {
      if (!archived) await prepareMentionAgents(workspace.id, user.id, commentMentionTargets(draft));
      const posted = archived
        ? await postHistoryComment(workspace.id, issue.id, { content:draft,parent_id:reply?.id,request_id:requestID.current }, files.map(file => staged.current.get(file.id)!))
        : await saveTaskComment(workspace.id,"issues/"+issue.id+"/comments","POST",{
        content:draft,type:"comment",parent_id:reply?.id,attachment_ids:files.map(file=>file.id),request_id:requestID.current
      });
      if ("id" in posted && typeof posted.id === "string") postedComment.current = posted.id;
      requestID.current = crypto.randomUUID();
      requestPayload.current = "";
      editor.current?.clear();
      setDraft("");
      setReply(null);
      setFiles([]);
      staged.current.clear();
      return posted;
    } finally {
      sending.current = false;
    }
  });
  useEffect(() => {
    if (!postedComment.current || !entries.some(entry => entry.id === postedComment.current)) return;
    if (timelineScroll.current) timelineScroll.current.scrollTop = timelineScroll.current.scrollHeight;
    postedComment.current = null;
  }, [entries, send.data]);
  useEffect(() => {
    const onFill = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text;
      if (!text || archived) return;
      onSectionChange?.("activity");
      const next=draft.trim() ? `${draft}\n${text}` : text;
      editor.current?.clear();
      editor.current?.insertText(next);
      setDraft(next);
      requestAnimationFrame(()=>{
        editor.current?.focus();
        document.querySelector(".v3-fixed-comment, .team-composer")?.scrollIntoView({ block: "nearest" });
      });
    };
    window.addEventListener(SIDECHAT_FILL_COMMENT, onFill);
    return () => window.removeEventListener(SIDECHAT_FILL_COMMENT, onFill);
  }, [archived,onSectionChange,draft]);
  const mention = (id: string, name: string, type = "agent") => {
    editor.current?.mention(id, name, type);
    setMenu(false);
    editor.current?.focus();
  };
  const candidates = [
    ...(people.agents.data || []).map((a) => ({
      id: a.id,
      name: people.name(a.id),
      type: "agent",
      disabled: !people.allowed(a),
      detail: text("mentionAgent"),
      secondary: "",
      aliases: [] as string[],
    })),
    ...(people.members.data || [])
      .filter((m) => m.user_id !== user.id)
      .map((m) => {
        const primary = people.name(m.user_id);
        const username = m.name?.trim() || "";
        return {
          id: m.user_id,
          name: primary,
          type: "member",
          disabled: false,
          detail: text("mentionMember"),
          secondary: username && username !== primary ? username : "",
          aliases: [m.name, m.email, m.real_name].filter(Boolean) as string[],
        };
      }),
    ...(people.squads.data || [])
      .filter((s) => !s.archived_at)
      .map((s) => ({
        id: s.id,
        name: s.name,
        type: "squad",
        disabled: !people.allowedSquad(s),
        detail: text("mentionSquad"),
        secondary: "",
        aliases: [] as string[],
      })),
  ].filter((candidate) =>
    !candidate.disabled &&
    [candidate.name, ...(candidate.aliases || [])].some((value) =>
      value.toLocaleLowerCase().includes(mentionQuery.toLocaleLowerCase()),
    ),
  );
  useEffect(() => {
    if (!menu) return;
    setActiveMention(
      Math.max(
        0,
        candidates.findIndex((candidate) => !candidate.disabled),
      ),
    );
  }, [menu]);
  useEffect(() => {
    mentionList.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeMention]);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !event.target.closest(".team-mention-container, .team-editor-wrap")
      )
        setMenu(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);
  const entryName = (entry: TimelineEntry) => {
    if (entry.actor_type === "system") return text("systemNotice");
    if (entry.actor_type === "agent" || entry.actor_type === "member") {
      const labeled = people.name(entry.actor_id);
      if (labeled && labeled !== text("unknownPerson") && labeled !== text("unassigned")) return labeled;
    }
    return entry.actor_name || people.name(entry.actor_id);
  };
  const previewEntry = (entry: TimelineEntry) => {
    if (isRecoveryNotice(entry)) return text("delegatedFailureNotice");
    const failure = failureForEntry(entry, runs);
    return failure
      ? text(runFailureHint(failure.error, failure.failure_reason))
      : excerpt(entry);
  };
  const activeSection=sections?.find(section=>section.id===sectionId);
  const canSend = !send.isPending && !uploading && Boolean(draft.trim() || files.length);
  const replying = reply ? entries.find((e) => e.id === reply.id) : null;
  return (
    <section
      className="team-timeline"
      data-guide-target="task-timeline"
      onKeyDownCapture={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (detail && !activeSection && !menu && e.key === "Enter" && (e.metaKey || e.ctrlKey) &&
            e.target instanceof Element && e.target.closest(".team-editor-wrap")) {
          e.preventDefault();
          if (canSend) send.mutate();
          return;
        }
        if (!menu) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setMenu(false);
          editor.current?.focus();
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          const direction = e.key === "ArrowDown" ? 1 : -1;
          for (let step = 1; step <= candidates.length; step++) {
            const index =
              (activeMention + direction * step + candidates.length) %
              candidates.length;
            if (!candidates[index].disabled) {
              setActiveMention(index);
              break;
            }
          }
        } else if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          const selected = candidates[activeMention];
          if (selected && !selected.disabled)
            mention(selected.id, selected.name, selected.type);
        }
      }}
    >
      <div ref={timelineScroll} className={detail ? "v3-issue-scroll" : undefined}>
      {children}
      {sections && <header className="v3-activity-heading v3-task-activity-heading"><nav className="v3-task-sections" aria-label="任务内容">
        {[{id:"activity",title:heading || "动态",count:activityCount},...sections].map(section=><button key={section.id} type="button" aria-pressed={(activeSection?.id || "activity") === section.id} onClick={()=>onSectionChange?.(section.id)}>{section.title}{section.count !== undefined && <small>{section.count}</small>}</button>)}
      </nav>{subscription}</header>}
      {activeSection ? activeSection.body : <>
      {!sections && (detail ? <header className="v3-activity-heading"><h2>{heading} <small>{activityCount}</small></h2>{subscription}</header>
        : <h3>{heading || text("collaboration")}</h3>)}
      {activityContext}
      {!detail && entries.length === 0 && <Empty>{text("noComments")}</Empty>}
      <div className={detail ? "v4-discussion-thread" : undefined}>{entries.map((entry) => {
        if (detail && entry.type === "activity") {
          return <div className="v3-property-event" id={`comment-${entry.id}`} key={entry.id}>
            <span><strong>{entryName(entry)}</strong><EventSummary action={entry.action || "updated"} details={entry.details} name={people.name} waiting={waitingAtEvaluation(entry, runs)}/></span>
            <time dateTime={entry.created_at}>{taskTimelineDate.format(new Date(entry.created_at))}</time>
          </div>;
        }
        const failedRun = failureForEntry(entry, runs);
        const sourceRun=runs.find(run=>run.id===entry.source_task_id);
        const archiveRuns=archiveAgentRuns.safeParse(entry.details?.archive_agent_runs).data || [];
        const parent = entry.parent_id ? byId.get(entry.parent_id) : undefined;
        const comment = entry.type === "comment" && !entry.deleted_at ? commentRows.data?.find(c => c.id === entry.id) : undefined;
        const replyTo = () => { setReply(entry); editor.current?.focus(); };
        const referenced = !entry.deleted_at && onOpenTask && taskReferences?.length
          ? [...new Set((entry.content || "").match(/#\d+\b/g))].flatMap(id => {
              const task = taskReferences.find(task => `#${task.number}` === id);
              return task ? [task] : [];
            }) : [];
        const commentContent = entry.type === "comment" ? (
          <>
            {sourceRun && <CommentExecution run={sourceRun}/>}
            {isRecoveryNotice(entry) && !entry.deleted_at ? (
              <div><p>{text("delegatedFailureNotice")}</p><details><summary>{text("diagnostics")}</summary><pre>{entry.content}</pre></details></div>
            ) : failedRun ? (
              <div>
                <p>
                  {text(
                    runFailureHint(
                      failedRun.error,
                      failedRun.failure_reason,
                    ),
                  )}
                </p>
                <details>
                  <summary>{text("diagnostics")}</summary>
                  <pre>{entry.content}</pre>
                </details>
              </div>
            ) : isEmojiStickerMessage(entry.deleted_at ? "" : entry.content || "") ? (
              <div className="room-emoji-sticker" aria-label="表情包">{entry.content}</div>
            ) : (
              <CollapsibleMessage
                content={
                  entry.deleted_at
                    ? text("deletedComment")
                    : entry.content || ""
                }
              />
            )}
            {referenced.map(task => <button type="button" className="v4-comment-task-reference" key={task.id}
              onClick={() => onOpenTask?.(task)}><small>{task.identifier}</small><strong>{task.title}</strong>
              <small>{text(`status.${task.status}`)}</small></button>)}
            <div className="team-comment-files">
              {entry.attachments?.map((f) => (
                archived ? <ArchiveCommentFile key={f.id} file={f} /> : <FileButton key={f.id} file={f} />
              ))}
            </div>
          </>
        ) : null;
        return (
          <article
            className={`team-entry-row ${entry.type === "activity" ? "team-activity" : "team-comment-entry"}`}
            id={`comment-${entry.id}`}
            key={entry.id}
          >
            {!detail && <Avatar name={entryName(entry)} />}
            <div>
              <div className="team-entry-meta">
                {detail && <><span className="v4-discussion-floor">{floorLabel(entry.id)}</span>
                  {entry.actor_type === "agent" ? <span className="v4-discussion-agent"><Bot size={13}/></span> : <Avatar name={entryName(entry)} />}</>}
                <strong>{entryName(entry)}</strong>
                {detail && <span className="v4-discussion-role" data-actor={entry.actor_type}>
                  {entry.actor_type === "agent" ? "智能体" : entry.actor_type === "member" ? "团队成员" : "系统"}
                </span>}
                <time dateTime={entry.created_at}>{detail ? taskTimelineDate.format(new Date(entry.created_at)) : new Date(entry.created_at).toLocaleString()}</time>
              </div>
              {entry.parent_id && (
                <button
                  className="team-reply-context"
                  disabled={!parent}
                  onClick={() => locate(`comment-${entry.parent_id}`)}
                >
                  <CornerDownRight size={13} />
                  <span>
                    <strong>
                      {text("replyTo")}{" "}
                      {parent ? (detail ? `${floorLabel(parent.id)} @${entryName(parent)}：` : entryName(parent)) : text("messageUnavailable")}
                    </strong>
                    <span>
                      {parent
                        ? parent.deleted_at
                          ? text("deletedComment")
                          : previewEntry(parent)
                        : text("messageUnavailable")}
                    </span>
                  </span>
                </button>
              )}
              {entry.type === "comment" ? (
                comment ? <CommentActions comment={comment} onReply={replyTo}>{commentContent}</CommentActions> : <>
                  {commentContent}
                  {!entry.deleted_at && <button className="v3-comment-reply" type="button" onClick={replyTo}>{text("reply")}</button>}
                </>
              ) : (
                <EventSummary
                  action={entry.action || "updated"}
                  details={entry.details}
                  name={people.name}
                  waiting={waitingAtEvaluation(entry, runs)}
                />
              )}

              {!entry.deleted_at && patrol?.findings?.[entry.id] && <WorkHelpFinding
                analysis={patrol.findings[entry.id]} onDismiss={() => patrol.dismiss.mutate(entry.id)}/>}
              {!!archiveRuns.length && <div className="archive-comment-agent-runs">
                {archiveRuns.map(run=><p key={run.id} role={run.status==="failed"?"alert":"status"}>{run.name} · {run.status==="failed" ? run.failure : run.status==="running" ? "正在回复…" : "等待回复…"}{run.status==="failed" && run.can_retry && <Action disabled={retryAgent.isPending} onClick={()=>retryAgent.mutate(run.id)}>重试</Action>}</p>)}
                <Failure error={retryAgent.error}/>
              </div>}
              <MemberExecutions entry={entry} runs={runs} name={people.name} />
            </div>
          </article>
        );
      })}{detail && entries.length === 0 && <Empty>{text("noComments")}</Empty>}</div>
      </>}
      </div>
      <div hidden={!!activeSection} className={detail ? "v3-fixed-comment" : undefined}><div className="team-composer">
        {replying && (
          <div className="team-reply-target">
            <button
              className="team-reply-context"
              onClick={() => locate(`comment-${replying.id}`)}
            >
              <span>
                <strong>
                  {text("replyTo")}{" "}
                  {detail ? `${floorLabel(replying.id)} @${entryName(replying)}` : entryName(replying)}
                </strong>
                <span>
                  {replying.deleted_at
                    ? text("deletedComment")
                    : previewEntry(replying)}
                </span>
              </span>
            </button>
            <Action
              aria-label={text("cancelReply")}
              size="icon-sm"
              onClick={() => setReply(null)}
            >
              <X size={14} />
            </Action>
          </div>
        )}
        <div className="team-editor-wrap">
          <MentionEditor
            placeholder={detail ? taskReferences?.length ? `留下评论…（输入 #${issue.number} 可引用关联任务）` : "留下评论…" : undefined}
            editorRef={editor}
            disabled={send.isPending}
            onChange={(value) => {
              setDraft(value);
            }}
            onMentionChange={query=>{setMenu(query!==null);setMentionQuery(query || "");setActiveMention(0);}}
          />
        </div>
        <Failure error={send.error || people.squads.error} />
        {!archived && send.data && "trigger_outcomes" in send.data && send.data.trigger_outcomes.some(outcome => outcome.status === "blocked") && (
          <p role="status" className="team-muted">评论已发送。{send.data.trigger_outcomes.filter(outcome => outcome.status === "blocked").map(outcome => `${people.name(outcome.target_id)}：${dispatchReason(outcome.reason_code)}`).join("；")}</p>
        )}
        <UploadFiles
          inputRef={fileInput}
          buttonLabel={detail ? "评论添加附件" : undefined}
          onPendingChange={setUploading}
          files={files}
          onChange={next => {
            const retained = new Set(next.map(f => f.id));
            for (const id of staged.current.keys()) if (!retained.has(id)) staged.current.delete(id);
            setFiles(next);
          }}
          maxFiles={archived ? 4 : undefined}
          stageFile={archived ? file => {
            if (!file.size || file.size > 3 * 1024 * 1024 || new TextEncoder().encode(file.name).length > 255) throw Error("单个附件须在 3 MB 以内");
            const id = crypto.randomUUID();
            staged.current.set(id, file);
            return historyAttachment(workspace.id, issue.id, id, file.name, file.size);
          } : undefined}
          disabled={send.isPending}
        >
          <div className="team-mention-container">
            {!detail && <Action aria-label="提及成员、智能体或小队" onClick={() => {setMentionQuery("");setMenu(!menu);}}>
              <AtSign size={16} />
              {text("mention")}
            </Action>}
            {menu && (
              <div
                className="team-mention-menu"
                role="listbox"
                aria-label={text("mention")}
                ref={mentionList}
              >
                {candidates.map((candidate, index) => (
                  <button
                    role="option"
                    aria-selected={activeMention === index}
                    key={`${candidate.type}:${candidate.id}`}
                    disabled={candidate.disabled}
                    onMouseEnter={() => setActiveMention(index)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      mention(candidate.id, candidate.name, candidate.type)
                    }
                  >
                    <Avatar name={candidate.name} />
                    <span>
                      {candidate.name}
                      <small>{candidate.secondary ? `${candidate.secondary} · ${candidate.detail}` : candidate.detail}</small>
                      {candidate.disabled && (
                        <small>{text("noPermission")}</small>
                      )}
                    </span>
                  </button>
                ))}
                {!candidates.length && <small>没有匹配的成员、智能体或小队</small>}
              </div>
            )}
          </div>
          {!detail && <ComposerEmojiButton
            disabled={send.isPending}
            onPick={(emoji) => editor.current?.insertText(emoji)}
          />}
          {detail && <small className="v3-comment-shortcut">{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+"} Enter 发送</small>}
          <Action
            primary
            aria-label={detail ? "发送评论" : undefined}
            disabled={!canSend}
            onClick={() => send.mutate()}
          >
            {detail ? <ArrowUp size={16}/> : <><Send size={15}/>{text(send.isPending ? "sending" : "send")}</>}
          </Action>
        </UploadFiles>
      </div></div>
    </section>
  );
}

function ArchiveCommentFile({file}: {file: Attachment}) {
  const { workspace } = useTeam();
  const [open, setOpen] = useState(false);
  const download = useTeamAction(async () => {
    if (!file.issue_id) return;
    const blob = await archivedTaskFile(workspace.id, file.issue_id, file.id);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  });
  return <><button className="team-file-link" onClick={() => setOpen(true)}>{file.filename}</button>
    {open && <Modal title={file.filename} onClose={() => setOpen(false)}><Action disabled={download.isPending} onClick={() => download.mutate()}>{text("download")}</Action><Failure error={download.error}/></Modal>}
  </>;
}
