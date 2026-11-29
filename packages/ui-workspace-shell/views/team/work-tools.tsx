import { ConversationComposer, ConversationTools } from "./conversation-composer";
import { TeamMarkdown } from "./markdown";
import { AtSign, ChevronDown, Plus, Sparkles, X, Send } from "../icons";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { z } from "zod";
import { ArrowDown, ArrowUp, ArrowUpRight, Bot, Folder, KeyRound, Layers, Lightbulb, ListTodo, MessageSquare, MessagesSquare, Paperclip, Search, ShieldAlert, UserRound } from "lucide-react";
import { readAttachment } from "../workbench/composer-files";
import workAvatar from "../../../../desktop/renderer/assets/ai-message-avatar.svg?inline";
import { AnswerMarkdown } from "../workbench/answer-markdown";
import { request } from "../workbench/api";
import {
  teamApi,
  useTeam,
  useTeamAction,
  useTeamQuery,
} from "./client";
import { Action, Empty, Failure, Modal, Textarea } from "./ui";

export function SidePanel({
  ws,
  firstPrompt="",
  handoff,
  embedded=false,
  issue,
  kind,
  id,
  close,
}: {
  ws: string;
  firstPrompt?:string;
  handoff?: { text: string };
  embedded?:boolean;
  issue?: { identifier: string; title: string };
  kind: string;
  id: string;
  close: () => void;
}) {
  const seeded=useRef(false), lastHandoff=useRef<{text:string}>(undefined), upload=useRef<HTMLInputElement>(null), history=useRef<HTMLDivElement>(null);
  const [files,setFiles]=useState<File[]>([]);
  const [fileError,setFileError]=useState("");
  const [mentions,setMentions]=useState(false);
  const [project,setProject]=useState(""), [permission,setPermission]=useState("default");
  const projects=useTeamQuery(["projects"],()=>teamApi.listProjects());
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
  const [prompt, setPrompt] = useState(firstPrompt),
    [messages, setMessages] = useState<{ q: string; a: string; files: File[] }[]>([]);
  const send = useTeamAction(async (seed?:string) => {
    const submitted=seed ?? prompt;
    const inputs=await Promise.all(files.map(file=>readAttachment(file,file.name)));
    const question=submitted.trim() || files.map(file=>file.name).join("、");
    const result = await request(
      ws,
      "/side-work",
      z.object({ answer: z.string() }),
      { kind, id, prompt:submitted, project_id:project, permission, files:inputs, history: messages.slice(-8).map(({q,a}) => ({question:q,answer:Array.from(a).slice(-4000).join("")})) },
    );
    setMessages((previous) => [...previous, { q: question, a: result.answer, files }]);
    setFiles([]);setFileError("");setMentions(false);setPrompt("");
  });
  useEffect(()=>{if(firstPrompt && !seeded.current){seeded.current=true;send.mutate(firstPrompt)}},[firstPrompt,send.mutate]);
  useEffect(()=>{
    if (!handoff || lastHandoff.current === handoff || send.isPending) return;
    lastHandoff.current=handoff;
    if (handoff.text) {setPrompt(handoff.text);send.mutate(handoff.text);}
  },[handoff,send.isPending,send.mutate]);
  useEffect(()=>{history.current?.scrollTo({top:history.current.scrollHeight});},[messages.length]);
  return (
    <aside className={"v3-side-chat"+(embedded?" v3-side-chat-embedded":"")} role={embedded?undefined:"dialog"} aria-label="临时 Work 会话" onKeyDown={e=>{if(e.key==="Escape" && !e.defaultPrevented){e.stopPropagation();close();}}}>
      {!embedded && <header>
        <h3>Work</h3>
        <button aria-label={issue?"关闭":"关闭聊天"} onClick={close}><X size={17}/></button>
      </header>}
      {issue && <div className="v3-side-context"><ListTodo size={15}/><span><small>当前任务 · {issue.identifier}</small><strong>{issue.title}</strong></span></div>}
      <div className="v3-side-messages" ref={history} aria-live="polite">
      {messages.map((m, i) => (
        <article key={i}>
          <div className="v3-side-question"><TeamMarkdown content={m.q} images={false}/></div>
          {m.files.map((file,index)=><button className="v3-side-file" key={index} onClick={()=>download(file)}><Paperclip size={13}/>{file.name}</button>)}
          <div className="v3-side-answer"><img src={workAvatar} alt=""/><div><strong>Work</strong><AnswerMarkdown content={m.a}/></div></div>
        </article>
      ))}
        {send.isPending && <p role="status">Work 正在思考…</p>}
      </div>
      <div className="v3-side-input">
        <ConversationComposer className="v3-side-composer">
          {files.length>0 && <div className="v3-side-files">{files.map((file,index)=>
            <button key={index} className="v3-side-file" disabled={send.isPending} aria-label={"移除 "+file.name}
              onClick={()=>{setFiles(previous=>previous.filter((_,i)=>i!==index));setFileError("");}}><Paperclip size={13}/>{file.name}<X size={12}/></button>)}</div>}
          <Textarea aria-label="临时会话消息" value={prompt} disabled={send.isPending}
            placeholder="今天帮你做些什么？ @ 邀请伙伴" maxLength={8000}
            onChange={e=>{setPrompt(e.target.value);setMentions(e.target.value.endsWith("@"));}}
            onKeyDown={e=>{
              if(e.key==="Escape" && mentions){e.preventDefault();e.stopPropagation();setMentions(false);}
              if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing){
                e.preventDefault(); if((prompt.trim()||files.length) && !send.isPending) send.mutate(undefined);
              }
            }}/>
          <ConversationTools className="v3-side-actions">
            <input type="file" ref={upload} multiple hidden aria-label="选择临时附件"
              onChange={e=>{pickFiles(Array.from(e.target.files||[]));e.target.value="";}}/>
            <button aria-label="添加附件" disabled={send.isPending} onClick={()=>upload.current?.click()}><Plus size={18}/></button>
            <button aria-label="提及协作者" aria-expanded={mentions} disabled={send.isPending} onClick={()=>setMentions(!mentions)}><AtSign size={16}/></button>
            {mentions && <div className="v3-side-mentions" role="status">临时会话仅限你与 Work 讨论<button aria-label="收起候选" onClick={()=>setMentions(false)}><X size={13}/></button></div>}
            <button className="v3-side-send" aria-label="发送" disabled={(!prompt.trim()&&!files.length)||send.isPending} onClick={()=>send.mutate(undefined)}><Send size={16}/></button>
          </ConversationTools>
          <div className="v3-side-scope">
            <label><Folder size={14}/><span>{projects.data?.projects.find(p=>p.id===project)?.title || "当前协作空间"}</span><ChevronDown size={12}/>
              <select aria-label="工作空间" value={project} disabled={send.isPending} onChange={e=>setProject(e.target.value)}>
                <option value="">当前协作空间</option>{projects.data?.projects.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}
              </select></label>
            <label><KeyRound size={14}/><span>{permission==="full"?"完全访问":"默认权限"}</span><ChevronDown size={12}/>
              <select aria-label="执行权限" value={permission} disabled={send.isPending} onChange={e=>setPermission(e.target.value)}>
                <option value="default">默认权限</option><option value="full">完全访问</option>
              </select></label>
          </div>
        </ConversationComposer>
        {fileError && <p role="alert">{fileError}</p>}
        <Failure error={send.error || projects.error} />
        <small>Work 与你一起，把想法变成成果</small>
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
  const members = useTeamQuery(
    ["members"],
    () => teamApi.listMembers(workspace.id),
    open && !!term,
  );
  const agents = useTeamQuery(
    ["agents"],
    () => teamApi.listAgents({ workspace_id: workspace.id }),
    open && !!term,
  );
  const squads = useTeamQuery(
    ["squads"],
    () => teamApi.listSquads(),
    open && !!term,
  );
  const items: WorkspaceSearchItem[] = [
    ...(results.data || []).flatMap((r): WorkspaceSearchItem[] => {
      if (r.kind === "issue") return [{key:`issue:${r.id}`,kind:"任务",label:r.title,detail:"任务",path:"/issue/"+r.id}];
      if (r.kind === "project") return [{key:`project:${r.id}`,kind:"项目",label:r.title,detail:"项目",path:"?view=projects&project="+r.id}];
      if (r.kind === "room") return [{key:`room:${r.id}`,kind:"会话",label:r.title,detail:"团队会话",path:"?view=rooms&room="+r.source_id}];
      if (r.kind === "room-message") return [{key:`room-message:${r.id}`,kind:"聊天记录",label:r.title,detail:"团队会话消息",path:"?view=rooms&room="+r.source_id+"&message="+r.id}];
      if (r.kind === "work") return [{key:`work:${r.id}`,kind:r.id===r.source_id?"会话":"聊天记录",label:r.title,detail:"Work",path:"?view=workbench&conversation="+r.source_id}];
      return [];
    }),
    ...(members.data || []).flatMap((m): WorkspaceSearchItem[] => {
      const label=m.name || m.email || "";
      return label.toLocaleLowerCase().includes(term.toLocaleLowerCase()) || m.email?.toLocaleLowerCase().includes(term.toLocaleLowerCase())
        ? [{key:"member:"+m.user_id,kind:"成员",label,detail:m.email || "团队成员",path:"?view=settings&members=1"}]
        : [];
    }),
    ...(agents.data || []).flatMap((a): WorkspaceSearchItem[] =>
      !a.archived_at && (a.name+" "+(a.description || "")).toLocaleLowerCase().includes(term.toLocaleLowerCase())
        ? [{key:"agent:"+a.id,kind:"智能体",label:a.name,detail:a.description || "智能体",path:"?view=agents&agent="+a.id}]
        : []
    ),
    ...(squads.data || []).flatMap((s): WorkspaceSearchItem[] =>
      !s.archived_at && (s.name+" "+(s.description || "")).toLocaleLowerCase().includes(term.toLocaleLowerCase())
        ? [{key:"squad:"+s.id,kind:"智能体小队",label:s.name,detail:s.description || "智能体小队",path:"?view=squads&squad="+s.id}]
        : []
    ),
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
  const busy = results.isPending || members.isPending || agents.isPending || squads.isPending;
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
      <Failure error={results.error || members.error || agents.error || squads.error} />
      <div className="workbench-search-results" id="workbench-search-results" ref={resultsList}>
        {term && visible.length > 0 && <div className="workbench-search-count" role="status">{visible.length} 条结果</div>}
        {visible.map((item,index) => {
          const Icon=workspaceSearchIcons[item.kind];
          return <button key={item.key} type="button" aria-current={index===selected || undefined} onPointerEnter={() => setActive(index)} onFocus={() => setActive(index)} onClick={() => choose(item)}>
            <span className="workbench-search-result-icon"><Icon size={16}/></span><span className="workbench-search-result-label"><strong>{item.label}</strong><small>{item.kind}{item.detail && " · "+item.detail}</small></span><ArrowUpRight size={15}/>
          </button>;
        })}
        {(!term || (!visible.length && !busy && !results.error && !members.error && !agents.error && !squads.error)) && (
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
    navigate = useNavigate();
  const [offer, setOffer] = useState<z.infer<typeof Suggestion> | null>(null),
    [why, setWhy] = useState(false),
    [expanded, setExpanded] = useState(false);
  const operation = useRef(0); // Odd while an action is in flight; completed actions invalidate older polls.
  const preference = `mw-reminder:${workspace.id}:${user.id}`;
  const toggle = (next: boolean) => {
    setExpanded(next);
    setWhy(false);
    try { localStorage.setItem(preference, next ? "open" : "closed"); } catch { /* Server pending state is independent of storage. */ }
  };
  useEffect(() => {
    let alive = true, pending = false, lastKey = Date.now(), restore = true;
    const key = () => { lastKey = Date.now(); };
    const check = async (action: "check" | "pending") => {
      const version = operation.current;
      if (pending || version % 2 || (action === "check" && (
        document.hidden || Date.now() - lastKey < 8000 ||
        document.querySelector("[role=dialog],.v3-side-chat")
      ))) return;
      pending = true;
      try {
        const data = await request(workspace.id, "/suggestions", Suggestion.partial(), { action });
        const parsed = Suggestion.safeParse(data);
        if (!alive || version !== operation.current) return;
        setOffer(parsed.success ? parsed.data : null);
        if (parsed.success && parsed.data.fresh) {
          setExpanded(true);
          setWhy(false);
          try { localStorage.setItem(preference, "open"); } catch { /* optional UI preference */ }
        } else if (restore && parsed.success) {
          try { setExpanded(localStorage.getItem(preference) === "open"); } catch { /* optional UI preference */ }
        }
        restore = false;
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
  }, [workspace.id, preference]);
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
