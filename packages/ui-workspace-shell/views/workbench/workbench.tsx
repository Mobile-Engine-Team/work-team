import {privateMention} from "../team/private-mention";
import {InviteCard} from "../team/invite-card";
import {useConversationMentions} from "../team/conversation-mentions";
import { ConversationViewCard, ConversationViewPreview } from "./conversation-view-preview";
import { TeamMarkdown } from "../team/markdown";
import { ConversationComposer, ConversationTools, HomeComposerBody, ConversationSendGlyph } from "../team/conversation-composer";
import {
  CollapsibleAnswer,
  ComposerCharHint,
  composerOverLimit,
  useComposerMaxChars,
} from "../team/collapsible-answer";
import {useMessageAnchor} from "../team/locate-message";
import brandMark from "../../../../desktop/renderer/assets/welcome-brand-mark.svg?inline";
import workAvatar from "../../../../desktop/renderer/assets/ai-message-avatar.svg?inline";
import {mentionsWork,mentionRoute,mentionTargets, type MentionTarget} from "./mention-targets";
import {prepareMentionAgents} from "../team/mention-runtime";
import {readAttachment} from "./composer-files";
import {useTeamPeople} from "../team/tasks";
import { memberPrimary, memberSecondary } from "../team/member-display";
import {CreationTabs, WorkbenchTaskComposer} from "./task-composer";
import {teamFetch} from "../team/request-transport";
import {teamServer} from "../team/client";
import {WorkspaceNavigation} from "./workspace-navigation";
import {ModuleRail} from "./module-rail";
import {SidebarResize,useSidebarWidth} from "./sidebar-resize";
import {PersonalSettings} from "../team/preferences";
import {RunnerPairModal} from "../team/remote-host";
import {WorkAction} from "./work-action";
import { ConversationHeader } from "../team/conversation-header";
import {ConversationPeople,ConversationMemberList,ConversationManagement,ConversationInformation,ConversationProject} from "../team/conversation-people";
import { RoomSearch } from "../team/room-search";
import { WorkspaceSearch,SidePanel } from "../team/work-tools";
import { usePageAssembly } from "../pages";
import { evidenceDestination } from "./evidence-presentation";
import { EvidenceDetails } from "./evidence-details";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AtSign, Paperclip, X, ChevronRight, PanelLeftClose, PanelLeftOpen, PanelRightOpen, PanelsTopLeft, Search,
  Pin as PinIcon,
  Plus, CirclePlus,
  Folder,
  Users,
  ArrowUp,
  ArrowLeft,
  RefreshCw,
  ExternalLink,
  Trash2, Settings, ListTodo,
} from "lucide-react";
import { useTeam, useTeamQuery, text, teamApi } from "../team/client";
import { Action, Failure, Modal } from "../team/ui";
import {
  request,
  StateSchema,
  IDSchema,
  StatusSchema,
  WorkbenchAccessError,
  streamProgress,
  type Result,
  type Evidence,
} from "./api";
import { z } from "zod";
import "./workbench.css";
import { DynamicView, type LayoutStateChange } from "./dynamic-view";
import { canPreviewAnswer, canPinAnswer } from "./conversation-view-state";
import { AnswerOutcome, hasAnswerBody } from "./answer-outcome";
import { ComposerScopeSchema, ResultSchema, workspaceScope, type ComposerScope, type Message, type State } from "./schemas";
import { WorkScopePicker } from "./scope-picker";
import {
  ExperienceGuide,
  ExperienceGuideTrigger,
  experienceGuideHasProgress,
  type GuideAction,
} from "./experience-guide";
import { WorkPatrolPanel } from "../team/work-patrol";
import { HomePrompts } from "./home-prompts";

function readSession(key: string): unknown {
  try { return JSON.parse(sessionStorage.getItem(key) || "null"); }
  catch { return null; }
}

function conversationTitle(prompt: string) {
  const firstLine = prompt.split(/\r?\n/).find(line => line.trim()) ?? "";
  const plain = firstLine.replace(/^\s{0,3}(?:#{1,6}\s+|>\s+|[-+*]\s+)/, "")
    .replace(/!?(?:\[([^\]\n]+)\])\([^\n)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)([^\n]+?)\1/g, "$2").trim();
  return Array.from(plain || "Work").slice(0, 80).join("");
}

function WorkbenchTable({
  block,
  refs,
}: {
  block: Result["view"]["blocks"][number];
  refs: (ids: string[]) => ReactNode;
}) {
  const columns =
    block.columns?.length &&
    block.items.every((item) => item.cells?.length === block.columns?.length)
      ? block.columns
      : undefined;
  return (
    <div className="wb-table-scroll">
      <table>
        <thead>
          <tr>
            {columns ? (
              columns.map((column, i) => <th key={i}>{column}</th>)
            ) : (
              <>
                <th>{text("name")}</th>
                <th>{text("wb.details")}</th>
              </>
            )}
            <th>{text("wb.evidence")}</th>
          </tr>
        </thead>
        <tbody>
          {block.items.map((item, i) => (
            <tr key={i}>
              {columns ? (
                item.cells?.map((cell, j) => <td key={j}>{cell}</td>)
              ) : (
                <>
                  <td>
                    {item.title}
                    {item.group && <small>{item.group}</small>}
                  </td>
                  <td>
                    {item.value && <strong>{item.value}</strong>}
                    {item.text}
                  </td>
                </>
              )}
              <td>{refs(item.evidenceIds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function View({
  result,
  generating = false,
  onEvidence,
  onEntity,
  onFollowUp,
  onStateChange,
  boardActions,
}: {
  result: Result;
  generating?: boolean;
  onEvidence: (e: Evidence) => void;
  onEntity: (e: Evidence) => void;
  onFollowUp: (s: string) => void;
  onStateChange?: LayoutStateChange;
  boardActions?: ReactNode;
}) {
  // Prefer A2UI/dynamic boards over leftover prose. ResultFromAgentOutput often
  // keeps a short markdown caption alongside createSurface ops; showing only
  // markdown hid the actual board in 视图预览.
  if (result.dynamic?.plan)
    return (
      <>
        <DynamicView
          result={result}
          generating={generating}
          onEvidence={onEvidence}
          onEntity={onEntity}
          onStateChange={onStateChange}
          onFollowUp={onFollowUp}
          boardActions={boardActions}
        />
        {!!result.markdown?.trim() && (
          <div className="wb-answer-caption">
            <TeamMarkdown content={result.markdown} images={false} />
          </div>
        )}
      </>
    );
  if (result.markdown) return <TeamMarkdown content={result.markdown} images={false}/>;
  const refs = (ids: string[]) =>
    ids.map((id) => {
      const e = result.evidence.find((x) => x.id === id);
      return e ? (
        <button
          className="wb-evidence-link"
          key={id}
          onClick={() => onEvidence(e)}
        >
          {e.title || e.kind}
          <ExternalLink size={11} />
        </button>
      ) : null;
    });
  return (
    <div className="wb-result">
      <header>
        <h2>{result.view.title}</h2>
        <small>
          {text("wb.snapshot")} ·{" "}
          {new Date(result.generatedAt).toLocaleString()}
        </small>
      </header>
      <div className="wb-blocks">
        {result.view.blocks.map((block, index) => (
          <section key={index} className={`wb-block wb-${block.type}`}>
            <h3>{block.title}</h3>
            {block.text && <p>{block.text}</p>}
            {block.type === "table" ? (
              <WorkbenchTable block={block} refs={refs} />
            ) : (
              <div className="wb-items">
                {block.items.map((item, i) => (
                  <article key={i}>
                    {item.group && (
                      <small className="wb-group">{item.group}</small>
                    )}
                    {item.value && (
                      <strong className="wb-value">{item.value}</strong>
                    )}
                    <h4>{item.title}</h4>
                    {item.text && <p>{item.text}</p>}
                    <div className="wb-refs">{refs(item.evidenceIds)}</div>
                  </article>
                ))}
              </div>
            )}
            <div className="wb-refs">{refs(block.evidenceIds)}</div>
          </section>
        ))}
      </div>
      {result.view.limitations.length > 0 && (
        <aside className="wb-limitations">
          <strong>{text("wb.limitations")}</strong>
          {result.view.limitations.map((item, i) => (
            <p key={i}>{item}</p>
          ))}
        </aside>
      )}
    </div>
  );
}

export function WorkbenchShell({
  children,
  onLogout,
  view,
  issueId,
}: {
  children: ReactNode;
  onLogout:()=>void;
  view: string;
  issueId?: string;
}) {
  const { workspace, user } = useTeam();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const client = useQueryClient();
  const { entries } = usePageAssembly();
  const conversation = params.get("conversation") || "";
  const pinID = params.get("pin") || "";
  const [editBoard, setEditBoard] = useState<{conversation: string; message: string} | null>(null);
  const [pendingPreview, setPendingPreview] = useState<{
    scope: string; conversation: string; message: string; revokedAt: number; revision: boolean; previous?: string; opened?: boolean;
  } | null>(null);
  const [boardPreview, setBoardPreview] = useState<{conversation: string; message: string} | null>(null);
  const [conversationName,setConversationName]=useState<string|null>(null);
  const [settingsProject,setSettingsProject]=useState("");
  const [conversationPanel,setConversationPanel] = useState<{id:string; panel:"search"|"work"|"members"|"settings"} | null>(null);
  const openConversationPanel = conversationPanel?.id === conversation ? conversationPanel.panel : "";
  const sourcePin = params.get("sourcePin") || "";
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [progress, setProgress] = useState("");
  const [revokedAt, setRevokedAt] = useState(0);
  const layoutStates = useRef<
    Record<string, Record<string, Record<string, unknown>>>
  >({});
  const rail=useSidebarWidth("left","work-team");
  useLayoutEffect(()=>{
    const root=document.querySelector<HTMLElement>(".team-root");
    if(rail.width) root?.style.setProperty("--rail",rail.width+"px");
    return ()=>{root?.style.removeProperty("--rail");};
  },[rail.width]);
  const [collapsed,setCollapsed]=useState(()=>window.innerWidth<=760);
  const wideCollapsed=useRef(false);
  useEffect(()=>{
    const compact=window.matchMedia("(max-width: 760px)");
    const adapt=()=>setCollapsed(compact.matches || wideCollapsed.current);
    compact.addEventListener("change",adapt);
    return ()=>compact.removeEventListener("change",adapt);
  },[]);
  const [accountMenu,setAccountMenu]=useState(false),[prefs,setPrefs]=useState("");
  const [experienceGuide,setExperienceGuide]=useState(false);
  const [runnerPairOpen,setRunnerPairOpen]=useState(false);
  const [guideProgress,setGuideProgress]=useState(()=>experienceGuideHasProgress());
  const accountEntry=useRef<HTMLButtonElement>(null);
  const [switchAccount,setSwitchAccount]=useState(false);
  const accountPopup=useRef<HTMLElement>(null);
  useEffect(()=>{setAccountMenu(false)},[view]);
  useEffect(()=>{
    if(!accountMenu) return;
    function dismiss(event:PointerEvent){if(!accountPopup.current?.contains(event.target as Node))setAccountMenu(false)}
    function keyboard(event:KeyboardEvent){if(event.key==="Escape"){setAccountMenu(false);accountEntry.current?.focus()}}
    document.addEventListener("pointerdown",dismiss);
    document.addEventListener("keydown",keyboard);
    return ()=>{document.removeEventListener("pointerdown",dismiss);document.removeEventListener("keydown",keyboard)};
  },[accountMenu]);
  const people=useTeamPeople();
  const selfLabel=memberPrimary(people.members.data?.find(m=>m.user_id===user.id)) || user.name || "我";
  const partnerDirectory: MentionTarget[] = [
    ...(people.members.data || []).filter(m=>m.user_id!==user.id).map(m=>{
      const primary=memberPrimary(m)||m.email||m.name;
      const username=memberSecondary(m)||m.name;
      return {
        kind:"member" as const,
        id:m.user_id,
        label:primary,
        aliases:[...new Set([username,m.email,m.name].filter(Boolean).filter(v=>v!==primary))],
      };
    }),
    ...(people.agents.data || []).filter(a=>!a.archived_at && a.system_key!=="mobilework" && people.allowed(a)).map(a=>({kind:"agent" as const,id:a.id,label:a.name})),
    ...(people.squads.data || []).filter(people.allowedSquad).map(s=>({kind:"squad" as const,id:s.id,label:s.name})),
  ];
  const [attachmentError,setAttachmentError]=useState("");
  const [uploads,setUploads]=useState<{file:File;key:string}[]>([]);
  const selectFiles=useRef<HTMLInputElement>(null);
  function addFiles(files:File[]){
    if(files.length+uploads.length>4 || files.some(f=>f.size>3*1024*1024)){
      setAttachmentError("每条消息最多四个附件，单个附件上限 3 MB");return;
    }
    setAttachmentError("");
    setUploads(previous=>[...previous,...files.map(file=>({file,key:crypto.randomUUID()}))]);
  }
  const scope = `${user.id}:${workspace.id}`;
  useEffect(() => {
    layoutStates.current = {};
  }, [scope, revokedAt]);
  const draftKey = `mobilework.workbench.draft:${scope}:${conversation || "new"}`;
  const [draft, setDraft] = useState(
    () => sessionStorage.getItem(draftKey) || "",
  );
  const [roomInvite, setRoomInvite] = useState<{
    draftKey:string; routing:string; targets:MentionTarget[];
    preview?:{revision:string;excerpt:string;sources?:{id:string;title:string}[] | null};
    previewError?:string;
  } | null>(null);
  const composerMax = useComposerMaxChars();
  const overLimit = composerOverLimit(draft, composerMax);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const composerMentions=useConversationMentions(composerInput,draft,value=>{setDraft(value);sessionStorage.setItem(draftKey,value);},[{kind:"agent",id:"work",label:"Work",aliases:["团队助手"]},...partnerDirectory]);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [canExpandComposer, setCanExpandComposer] = useState(false);
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    const resize = () => {
      const normalLimit = Math.min(180, window.innerHeight * 0.25);
      const limit = composerExpanded ? Math.min(420, window.innerHeight * 0.45) : normalLimit;
      input.style.maxHeight = `${limit}px`;
      input.style.height = "0px";
      const fullHeight = input.scrollHeight;
      input.style.height = `${Math.max(input.closest(".wb-home") ? 109 : input.closest(".wb-conversation") ? 84 : 115, Math.min(fullHeight, limit))}px`;
      setCanExpandComposer(fullHeight > normalLimit);
    };
    resize();
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth !== width) { width = input.clientWidth; resize(); }
    });
    observer.observe(input);
    window.addEventListener("resize", resize);
    return () => { observer.disconnect(); window.removeEventListener("resize", resize); };
  }, [draft, composerExpanded, view, pinID, conversation]);
  useEffect(() => { setComposerExpanded(false); }, [draftKey]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    setDraft(sessionStorage.getItem(draftKey) || "");
    setUploads([]);setAttachmentError("");composerMentions.close();
    setRoomInvite(null);
  }, [draftKey]);
  const queryKey = ["team", workspace.id, "workbench", user.id, conversation];
  const state = useQuery({
    queryKey,
    queryFn: () =>
      request(
        workspace.id,
        conversation ? `?conversation=${conversation}` : "",
        StateSchema,
      ),
    refetchInterval: (q) =>
      q.state.data?.runtimeStatus === "warming" ||
      q.state.data?.runtimeStatus === "unavailable" ||
      q.state.data?.messages.some((m) => m.status === "running") ||
      q.state.data?.pins.some((p) => p.status === "refreshing")
        ? 1500
        : 15000,
  });
  const data =
    state.error instanceof WorkbenchAccessError ||
    state.dataUpdatedAt <= revokedAt
      ? undefined
      : state.data;
  useEffect(() => {
    if (!(state.error instanceof WorkbenchAccessError)) return;
    layoutStates.current = {};
    layoutStates.current = {};
    setEvidence(null);
    client.removeQueries({
      queryKey: ["team", workspace.id, "workbench", user.id],
      predicate: (q) => q.queryKey[4] !== conversation,
    });
    // Drop the active query's cached private payload while retaining its access error.
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (query?.state.data !== undefined) query.setState({ data: undefined });
  }, [state.error, workspace.id, user.id, conversation, client]);
  useEffect(() => {
    if (
      !data?.messages.some((m) => m.status === "unavailable") &&
      !data?.pins.some((p) => p.status === "unavailable")
    )
      return;
    layoutStates.current = {};
    setEvidence(null);
    client.removeQueries({
      queryKey: ["team", workspace.id, "workbench", user.id],
      predicate: (q) => q.queryKey[4] !== conversation,
    });
  }, [state.dataUpdatedAt, workspace.id, user.id, conversation, client]);
  const boardVersions = data?.messages.filter(canPreviewAnswer) ?? [];
  const boardKey = (message: Message) => message.viewId ?? message.id;
  const latestBoards = new Map<string, Message>();
  for (const message of boardVersions) {
    // A validated streamed surface is previewable; pinning still requires completion.
    latestBoards.delete(boardKey(message));
    latestBoards.set(boardKey(message), message);
  }
  const conversationBoards = [...latestBoards.values()];
  const selectedBoard = boardPreview?.conversation === conversation && !openConversationPanel
    ? boardVersions.find(message => message.id === boardPreview.message) : undefined;
  const selectedVersions = selectedBoard ? boardVersions.filter(message => boardKey(message) === boardKey(selectedBoard)) : [];
  const editingBoard = editBoard?.conversation === conversation ? boardVersions.find(message => message.id === editBoard.message) : undefined;
  const [boardError, setBoardError] = useState("");
  const openBoard = (message: string) => {
    setBoardError("");
    setConversationPanel(null);
    setBoardPreview({conversation, message});
  };
  const previewRequest = pendingPreview?.scope === scope && pendingPreview.conversation === conversation &&
    pendingPreview.revokedAt === revokedAt ? pendingPreview : null;
  useEffect(() => {
    setBoardPreview(null);
    setEditBoard(null);
    setBoardError("");
    // The first message is sent before the new conversation route is active.
    setPendingPreview(pending => pending?.scope === scope && pending.conversation === conversation &&
      pending.revokedAt === revokedAt ? pending : null);
  }, [scope, conversation, revokedAt]);
  useEffect(() => {
    if (!previewRequest) return;
    const result = data?.messages.find(message => message.id === previewRequest.message);
    if (!result) return;
    // Open only after the server has validated a real board surface, never for
    // ordinary Markdown. Keep updating the surface as A2UI events arrive.
    if (canPreviewAnswer(result) && !previewRequest.opened) {
      setConversationPanel(null);
      setBoardPreview({conversation, message: result.id});
      setBoardError("");
      if (result.status === "running") {
        setPendingPreview(pending => pending ? {...pending, opened: true} : null);
        return;
      }
    }
    if (result.status === "running") return;
    setPendingPreview(null);
    if (!canPinAnswer(result) && previewRequest.revision) {
      setBoardPreview(current => current?.message === result.id && previewRequest.previous
        ? {conversation, message: previewRequest.previous} : current);
      setBoardError(result.status === "completed" ? "这次回复未生成视图，已保留上一版。" : "未能生成新版本，已保留上一版。");
    }
  }, [previewRequest, conversation, data]);
  const pin = data?.pins.find((p) => p.id === pinID);
  const source = data?.pins.find((p) => p.id === sourcePin);
  const composerScopeKey = `mobilework.workbench.scope:${scope}:${conversation || (sourcePin ? `pin:${sourcePin}` : "new")}`;
  const [selection, setSelection] = useState<{ key: string; value: ComposerScope }>();
  const storedSelection = ComposerScopeSchema.safeParse(readSession(composerScopeKey));
  const lastMessage = data?.messages.at(-1);
  const composerScope = selection?.key === composerScopeKey ? selection.value :
    storedSelection.success ? storedSelection.data : lastMessage || source || workspaceScope;
  const selectScope = (value: ComposerScope) => {
    sessionStorage.setItem(composerScopeKey, JSON.stringify(value));
    setSelection({ key: composerScopeKey, value });
  };
  const composerVisible = view === "workbench" && !issueId && !pinID;
  const scopeProjects = useTeamQuery(["projects"], () => teamApi.listProjects(), composerVisible);
  useEffect(()=>setRoomInvite(null),[draft, uploads, composerScope.projectId]);
  const projectUnavailable = !!composerScope.projectId &&
    !scopeProjects.data?.projects.some(p => p.id === composerScope.projectId);
  const sourceUnavailable = !!sourcePin && !source && !conversation && !storedSelection.success && selection?.key !== composerScopeKey;
  const [pinRevision, setPinRevision] = useState<number | null>(null);
  useEffect(() => setPinRevision(null), [pinID, scope]);
  const history = useQuery({
    queryKey: ["team", workspace.id, "pinVersions", user.id, pinID, pin?.revision],
    enabled: Boolean(pin && data),
    queryFn: () => request(workspace.id, "/pins/" + pinID + "/versions", z.array(z.object({revision: z.number(), result: ResultSchema}))),
  });
  const pinResult = pinRevision === null ? pin?.result : history.data?.find(entry => entry.revision === pinRevision)?.result;
  const targetMessage = params.get("message");
  useMessageAnchor("work-message-", targetMessage, !!data?.messages.some(m=>m.id===targetMessage));
  const chatHistory = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);
  useLayoutEffect(() => { followChat.current = true; }, [conversation]);
  useLayoutEffect(() => {
    const el = chatHistory.current;
    if (el && conversation && !targetMessage && followChat.current) el.scrollTop = el.scrollHeight;
  }, [conversation, targetMessage, lastMessage, view, issueId, pinID]);
  const active = data?.messages.find((m) => m.status === "running");
  const assistantReady = data?.assistantReady ?? data?.modelReady;
  const runtimeNotice = assistantReady ? "" : data?.assistantReady === false ? "团队助手待连接（需在线 Mobile Coder 执行器）" : text(
    data?.runtimeStatus === "warming" ? "wb.warming" :
    data?.runtimeStatus === "unavailable" ? "wb.recovering" : "wb.noModel",
  );
  const openRuntimeSettings = () => navigate(`/team/${workspace.slug}?view=settings&manage=runtimes`);
  const canManageRuntime = people.members.data?.some(m => m.user_id === user.id && (m.role === "owner" || m.role === "admin")) ?? true;
  const refreshState = () =>
    client.invalidateQueries({
      queryKey: ["team", workspace.id, "workbench", user.id],
    });
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void streamProgress(
      workspace.id,
      active.id,
      controller.signal,
      setProgress,
      (message) =>
        client.setQueryData<State>(queryKey, (previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            messages: previous.messages.map((old) =>
              old.id === message.id &&
              (message.result?.dynamic?.seq || 0) >=
                (old.result?.dynamic?.seq || 0)
                ? message
                : old,
            ),
          };
        }),
    ).catch((error) => {
      if (error instanceof WorkbenchAccessError) {
        setRevokedAt(Date.now());
        client.setQueryData<State>(queryKey, (previous) =>
          previous ? { ...previous, messages: [], pins: [] } : previous,
        );
        client.removeQueries({
          queryKey: ["team", workspace.id, "workbench", user.id],
        });
        setEvidence(null);
        void refreshState();
      }
    });
    return () => {
      controller.abort();
      setProgress("");
    };
  }, [active?.id, workspace.id]);
  const refreshNavigation = () => client.invalidateQueries({
    queryKey: ["team", workspace.id, "navigation", user.id],
  });
  const sendingDraft = useRef(false);
  const send = useMutation({
    mutationFn: async (options?: {retry?: Message; regenerate?: Message; invite?: "share" | "new"}) => {
      if(sendingDraft.current)return;
      sendingDraft.current=true;
      try {
      const {retry, regenerate} = options ?? {};
      const activeSource = regenerate ?? (retry ? boardVersions.find(message => message.id === retry.sourceViewId) : editingBoard);
      if (retry?.sourceViewId && !activeSource) throw Error("原视图不可访问");
      const { projectId, permission } = retry ?? activeSource ?? composerScope;
      if (!retry && !regenerate && (projectUnavailable || sourceUnavailable)) throw Error("请重新选择可用的工作空间或项目");
      const original = retry ?? regenerate;
      const retryPrompt=original?.prompt;
      if (!original && composerOverLimit(draft, composerMax)) throw Error(`消息超过 ${composerMax} 字上限，请删减后再发送`);
      const files=original ? await Promise.all((original.files || []).map(async f=>{
        const response=await teamFetch(teamServer+"/api/workbench/input-files/"+f.id,{headers:{"X-Workspace-ID":workspace.id}});
        if(!response.ok)throw Error("原消息附件不可访问");
        return readAttachment(await response.blob(),f.filename);
      })) : await Promise.all(uploads.map(({file})=>readAttachment(file,file.name)));
      const inputKey=original?.id || uploads.map(f=>f.key).join(",");
      const prompt = (retryPrompt ?? draft).trim() || files.map(f=>f.filename).join("、");
      if (!original && composerOverLimit(prompt, composerMax)) throw Error(`消息超过 ${composerMax} 字上限，请删减后再发送`);
      if (!prompt || !data) return;
      const pendingKey = `mobilework.workbench.pending:${scope}:${conversation || "new"}`;
      const cached = z
        .intersection(ComposerScopeSchema, z.object({
          requestId: z.string(),
          conversationId: z.string(),
          prompt: z.string(),
          inputKey:z.string().optional(),
          routing:z.string().optional(),
          attachments:z.record(z.string(),z.string()).optional(),
          sourcePinId:z.string().optional(),
          sourceViewId:z.string().optional(),
        }))
        .safeParse(readSession(pendingKey));
      if(!retry && !regenerate && /(^|\s)@[^\s@]/u.test(prompt)){
        const mentioned=mentionTargets(prompt,partnerDirectory);
        if(mentioned.length){
          const selection = JSON.stringify([prompt, inputKey, projectId, mentioned.map(t=>[t.kind,t.id]), conversation || ""]);

          if (mentionRoute(mentioned,prompt) !== "group") {
            const key = cached.success && cached.data.routing === selection ? cached.data.requestId : crypto.randomUUID();
            await prepareMentionAgents(workspace.id,user.id,mentioned);
            sessionStorage.setItem(pendingKey,JSON.stringify({requestId:key,conversationId:conversation||"",prompt,inputKey,routing:selection,projectId,permission}));
            const destination = await privateMention(workspace,mentioned[0],prompt,files,projectId||"",key);
            setRoomInvite(null);
            sessionStorage.removeItem(pendingKey);sessionStorage.removeItem(draftKey);setDraft("");setUploads([]);
            setParams(destination);
            await refreshNavigation();
            return;
          }
          if (!options?.invite || roomInvite?.draftKey !== draftKey || roomInvite.routing !== selection) {
            const card = {draftKey, routing:selection, targets:mentioned};
            if(!conversation){setRoomInvite(card);return;}
            setBoardPreview(null);
            try {
              const {share_preview:preview} = await request(workspace.id,
                "/conversations/"+encodeURIComponent(conversation)+"?share_preview=true",
                z.object({share_preview:z.object({
                  revision:z.string(),excerpt:z.string(),
                  sources:z.array(z.object({id:z.string(),title:z.string()})).nullish(),
                }).optional()}));
              setRoomInvite({...card,preview});
            } catch {
              setRoomInvite({...card,previewError:"暂时无法核对会话历史。可另开新群，或取消后重试。"});
            }
            return;
          }
          const sourceConversation = options?.invite === "new" ? "" : conversation;
          const historyRevision = sourceConversation ? roomInvite?.preview?.revision : undefined;
          if (sourceConversation && !historyRevision) throw Error("请先重新核对会话历史");
          const routing=JSON.stringify([selection, options?.invite, historyRevision]);
          const sameMention=cached.success && cached.data.routing===routing && cached.data.prompt===prompt && (cached.data.inputKey||"")===inputKey;
          const key=sameMention?cached.data.requestId:crypto.randomUUID();
          await prepareMentionAgents(workspace.id,user.id,mentioned);
          sessionStorage.setItem(pendingKey,JSON.stringify({requestId:key,conversationId:conversation||"",prompt,inputKey,routing}));
          const room=await request(workspace.id,"/rooms",IDSchema,{
            kind:"group", include_work:!!sourceConversation || /(?:^|\s)@(?:work|团队助手)(?=$|[\s，。！？、,;:：；!?])/iu.test(prompt),
            members:mentioned.filter(t=>t.kind==="member").map(t=>t.id),
            agent_ids:mentioned.filter(t=>t.kind==="agent").map(t=>t.id),
            squad_ids:mentioned.filter(t=>t.kind==="squad").map(t=>t.id),
            first_agent_id:mentioned.find(t=>t.kind==="agent")?.id,
            title:(sourceConversation && (conversationName?.trim() || data.conversations.find(c=>c.id===sourceConversation)?.title) || `与 ${mentioned.map(t=>t.label).join("、")} 的协作群`).slice(0,100),
            request_id:key,
            content:prompt,
            files,
            project_id:projectId||"",
            ...(sourceConversation ? {source_conversation_id:sourceConversation, share_history:true, share_history_revision:historyRevision} : {}),
          });
          setRoomInvite(null);
          setParams({view:"rooms",room:room.id});
          sessionStorage.removeItem(pendingKey);sessionStorage.removeItem(draftKey);setDraft("");setUploads([]);
          await refreshNavigation();
          return;
        }
        if(!/@(?:work|团队助手)(?=$|[\s，。！？、,;:：；!?])/iu.test(prompt))throw Error("请选择当前工作区中可见的成员。");
      }
      // Team chat does not need a model, but a Work request must not create an
      // empty conversation when the service is still warming or unconfigured.
      const latest = data.messages.filter(m => m.status === "completed" && m.projectId === projectId).at(-1);
      const sourceViewId = activeSource?.id;
      const sourcePinId = !sourceViewId && !latest && source?.projectId === projectId && source.status === "ready" && source.result ? source.id : undefined;
      if (activeSource || sourcePinId ? !data.modelReady : !assistantReady) throw Error("Work 执行服务未就绪，请稍后重试。");
      if (activeSource) setBoardError("");
      const sameRequest = cached.success && cached.data.prompt === prompt &&
        (cached.data.inputKey || "") === inputKey && cached.data.projectId === projectId &&
        cached.data.permission === permission && cached.data.sourcePinId === sourcePinId && cached.data.sourceViewId === sourceViewId;
      let id = conversation || (sameRequest ? cached.data.conversationId : "");
      if (!id) {
        const c = await request(workspace.id, "/conversations", IDSchema, {
          title: conversationTitle(prompt),
        });
        id = c.id;
      }
      const requestId = sameRequest ? cached.data.requestId : crypto.randomUUID();
      sessionStorage.setItem(
        pendingKey,
        JSON.stringify({ requestId, conversationId: id, prompt, inputKey, projectId, permission, sourcePinId, sourceViewId }),
      );
      followChat.current = true;
      const submitted = await request(workspace.id, "/messages", IDSchema, {
        requestId,
        conversationId: id,
        prompt,
        files,
        projectId,
        permission,
        sourcePinId,
        sourceViewId,
        layoutState: sourceViewId ? layoutStates.current[`message:${sourceViewId}`] : latest ? layoutStates.current[`message:${latest.id}`] :
          sourcePinId ? layoutStates.current[`pin:${sourcePinId}`] : undefined,
      });
      sessionStorage.removeItem(pendingKey);
      if (!original) {
        sessionStorage.removeItem(draftKey);
        if (!conversation) sessionStorage.setItem(`mobilework.workbench.scope:${scope}:${id}`, JSON.stringify({ projectId, permission }));
      }
      if (mounted.current) {
        setPendingPreview({scope, conversation: id, message: submitted.id, revokedAt, revision: !!activeSource, previous: boardPreview?.message ?? activeSource?.id});
        if (retryPrompt === undefined) {setDraft("");setUploads([]);composerMentions.close();setEditBoard(null)}
        setParams({
          view: "workbench",
          conversation: id,
          ...(sourcePin ? { sourcePin } : {}),
        });
      }
      await Promise.all([refreshState(), refreshNavigation()]);
      } finally { sendingDraft.current=false; }
    },
  });
  const pinAction = useMutation({
    mutationFn: async ({
      messageId,
      replace = false,
    }: {
      messageId: string;
      replace?: boolean;
    }) => {
      const message = data?.messages.find((m) => m.id === messageId);
      if (!message || !canPinAnswer(message)) return;
      const original = replace ? data?.pins.find((p) => p.id === sourcePin) : undefined;
      if (replace && (!original || original.projectId !== message.projectId)) return;
      const saved = await request(
        workspace.id,
        original ? `/pins/${original.id}` : "/pins",
        IDSchema,
        { messageId, ...(original ? { revision: original.revision } : {}) },
        original ? "PUT" : "POST",
      );
      await refreshState();
      if (mounted.current) setParams({ view: "workbench", pin: saved.id });
    },
  });
  const refresh = useMutation({
    mutationFn: async ({id,force=false}:{id:string;force?:boolean}) => {
      const response = await request(workspace.id, `/pins/${id}/refresh${force?"?force=1":""}`, StatusSchema, {});
      await refreshState();
      return { id, status: response.status };
    },
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      await request(
        workspace.id,
        `/pins/${id}`,
        z.object({ ok: z.boolean() }),
        undefined,
        "DELETE",
      );
      if (mounted.current) setParams({ view: "workbench" });
      await refreshState();
    },
  });
  const cancelRun = useMutation({
    mutationFn: async (id: string) => {
      await request(workspace.id, `/messages/${id}/cancel`, StatusSchema, {});
      await refreshState();
    },
  });
  const prefill = (value: string) => {
    setDraft(value);
    sessionStorage.setItem(draftKey, value);
  };
  const attempted = useRef(new Set<string>());
  const refreshBudget = useRef({ pin: "", count: 0, last: 0 });
  useEffect(() => {
    if (
      !pin ||
      !data ||
      pin.status === "refreshing" ||
      !data?.modelReady ||
      pin.result?.fingerprint === pin.refreshKey
    )
      return;
    if (refreshBudget.current.pin !== pin.id)
      refreshBudget.current = { pin: pin.id, count: 0, last: 0 };
    if (
      refreshBudget.current.count >= 2 ||
      Date.now() - refreshBudget.current.last < 30000
    )
      return;
    const key = `${pin.id}:${pin.refreshKey}`;
    if (attempted.current.has(key)) return;
    attempted.current.add(key);
    refreshBudget.current.count++;
    refreshBudget.current.last = Date.now();
    refresh.mutate({id:pin.id});
  }, [pin?.id, pin?.status, pin?.result?.fingerprint, pin?.refreshKey, data?.modelReady]);
  const to = (query: Record<string, string>) =>
    navigate(`/team/${workspace.slug}?${new URLSearchParams(query)}`);
  const returnQuery: Record<string, string> = conversation
    ? { view: "workbench", conversation, ...(sourcePin ? { sourcePin } : {}) }
    : pinID
      ? { view: "workbench", pin: pinID }
      : { view: "workbench" };
  const openEvidence = (e: Evidence) => {
    setEvidence(null);
    const back = new URLSearchParams(returnQuery).toString();
    const destination = evidenceDestination(e);
    if (destination === "topic" && e.topicId)
      to({
        view: "projects",
        project: e.projectId,
        section: "overview",
        return: back,
        ...(e.kind === "comment" ? { comment: e.objectId } : {}),
      });
    else if (destination === "issue")
      navigate(
        `/team/${workspace.slug}/issue/${e.issueId}?${new URLSearchParams({ return: back, ...(e.kind === "comment" ? { comment: e.objectId } : {}) })}`,
      );
    else if (destination === "project")
      to({ view: "projects", project: e.projectId, return: back });
  };
  const showing = view === "workbench" && !issueId;
  const counts = data?.catalog.counts;
  const recommendations =
    counts && counts.issue > 0
      ? [text("wb.question1"), text("wb.question2"), text("wb.question3")]
      : [text("wb.emptyQuestion")];
  const isPrivateWork = showing && !!conversation && !pinID;
  useEffect(() => { setConversationPanel(null);setConversationName(null); }, [conversation, showing, workspace.id]);
  const home=showing && !pinID && !conversation && params.get("from")!=="agent";
  const homeTask = home && params.get("compose") === "task";
  const showEmptyHomeToolbar = home && !homeTask && !send.isPending && !active;
  const homePrompts = home && <HomePrompts
    projectTitle={scopeProjects.data?.projects.find(project => project.status === "in_progress" &&
      (!composerScope.projectId || project.id === composerScope.projectId))?.title}
    onPick={prompt => {
      prefill(prompt);
      if (homeTask) to({view: "workbench"});
      requestAnimationFrame(() => composerInput.current?.focus());
    }}
  />;
  let canSendToPeople = false;
  if (!assistantReady && /(^|\s)@[^\s@]/u.test(draft)) {
    try {
      canSendToPeople = mentionTargets(draft, partnerDirectory).length > 0;
    } catch { /* A mention Work cannot route must not bypass model readiness. */ }
  }
  const canSend=!!(draft.trim() || uploads.length) && !!data && (editingBoard || (sourcePin && !conversation) ? data.modelReady : assistantReady || canSendToPeople) && !send.isPending && !active && !projectUnavailable && !sourceUnavailable && !overLimit;
  const conversationSettings=useTeamQuery(["work-conversation-settings",user.id,conversation],()=>request(workspace.id,`/conversations/${conversation}`,z.object({title:z.string(),room_id:z.string().uuid().optional(),tasks:z.array(z.object({id:z.string(),title:z.string()}))})),!!conversation);
  useEffect(()=>{
    const room=conversationSettings.data?.room_id;
    if(room) setParams({view:"rooms",room});
  },[conversationSettings.data?.room_id]);
  const renameConversation=useMutation({mutationFn:async()=>{
    if(!conversationName?.trim())return;
    await request(workspace.id,`/conversations/${conversation}`,StatusSchema,{title:conversationName.trim()},"PUT");
    await Promise.all([refreshState(),refreshNavigation(),conversationSettings.refetch()]);setConversationName(null);
  }});
  const createSettingsProject=useMutation({mutationFn:async()=>{
    const project=await teamApi.createProject({title:settingsProject.trim(),lead_id:user.id,lead_type:"member"});
    await scopeProjects.refetch();selectScope({...composerScope,projectId:project.id});setSettingsProject("");
  }});
  const prepareTask=()=>{prefill("请将这段讨论整理为任务"+(draft.trim()?"\n\n"+draft:""));composerInput.current?.focus();};
  const suggest=()=>{prefill(recommendations[0]);composerInput.current?.focus()};
  const showPartners=()=>composerMentions.show("all");
  const runGuideAction=(action:GuideAction)=>{
    if(action==="expand-sidebar"){ wideCollapsed.current=false; setCollapsed(false); return; }
    if(action==="focus-composer"){ composerInput.current?.focus(); return; }
    if(action==="suggest"){ suggest(); return; }
    if(action==="show-partners"){ showPartners(); return; }
    if(action==="go-home"){ to({view:"workbench"}); return; }
    if(action==="open-task"){ to({view:"workbench",compose:"task"}); return; }
    if(action==="open-agents"){ to({view:"agents"}); return; }
    if(action==="open-squads"){ to({view:"squads"}); return; }
    if(action==="open-auto-tasks"){ to({view:"auto-tasks"}); return; }
    if(action==="open-auto-task-new"){ to({view:"auto-tasks",autoTask:"new"}); return; }
    if(action==="open-tasks"){ to({view:"tasks"}); return; }
    if(action==="open-projects"){ to({view:"projects"}); return; }
    if(action==="open-projects-create"){
      to({view:"projects",create:"1"});
      return;
    }
    if(action==="open-settings"){ to({view:"settings"}); return; }
    if(action==="open-task-display"){
      to({view:"tasks"});
      window.setTimeout(()=>{
        const trigger=document.querySelector<HTMLElement>('[data-guide-target="tasks-display"]');
        if(trigger && trigger.getAttribute("aria-expanded")!=="true") trigger.click();
      },120);
      return;
    }
    if(action==="open-recent-session"){
      wideCollapsed.current=false;
      setCollapsed(false);
      window.setTimeout(()=>{
        const recent=document.querySelector<HTMLElement>('[data-guide-target="nav-recents"] .mw-nav-row');
        if(recent) recent.click();
        else to({view:"workbench"});
      },80);
      return;
    }
    if(action==="open-first-task"){
      const openCard=()=>{
        const title=document.querySelector<HTMLElement>(".v3-card-title");
        if(title){ title.click(); return true; }
        const row=document.querySelector<HTMLElement>(".v3-task-table a, .v3-task-row a, a[href*='/issue/']");
        if(row){ row.click(); return true; }
        return false;
      };
      if(document.querySelector('[data-guide-target="task-timeline"],[data-guide-target="task-companion"]')) return;
      to({view:"tasks"});
      window.setTimeout(()=>{
        if(openCard()) return;
        window.setTimeout(openCard,280);
      },160);
      return;
    }
    if(action==="open-companion"){
      const open=()=>{
        const btn=document.querySelector<HTMLElement>('[data-guide-target="room-companion"],[data-guide-target="task-companion"]');
        if(btn && btn.getAttribute("aria-expanded")!=="true") btn.click();
      };
      const existing=document.querySelector<HTMLElement>('[data-guide-target="room-companion"],[data-guide-target="task-companion"]');
      if(existing){ open(); return; }
      wideCollapsed.current=false;
      setCollapsed(false);
      window.setTimeout(()=>{
        const recent=document.querySelector<HTMLElement>('[data-guide-target="nav-recents"] .mw-nav-row');
        if(recent) recent.click();
        window.setTimeout(open,220);
      },80);
      return;
    }
    if(action==="open-suggestion"){
      const trigger=document.querySelector<HTMLElement>('[data-guide-target="work-suggestion"]');
      if(trigger && trigger.getAttribute("aria-expanded")!=="true") trigger.click();
    }
  };
  const isLibrary = view === "library";
  return (
    <div className={"wb-shell"+(collapsed?" rail-collapsed":"")+(view==="inbox"?" wb-shell--inbox":"")+(isLibrary?" wb-shell--library":"")}>
      <ExperienceGuide
        open={experienceGuide}
        onClose={()=>{setExperienceGuide(false);setGuideProgress(experienceGuideHasProgress());}}
        onAction={runGuideAction}
        available={entries}
      />
      {view!=="inbox"&&collapsed&&<button type="button" className="mw-sidebar-expand" aria-label="展开侧栏" onClick={()=>{wideCollapsed.current=false;setCollapsed(false)}}><PanelLeftOpen size={15}/></button>}
      {switchAccount&&<Modal title="切换当前用户" onClose={()=>setSwitchAccount(false)}><p>当前登录为 {selfLabel}{memberSecondary(people.members.data?.find(m=>m.user_id===user.id))?`（${user.name}）`:""}。切换后，请用另一个账号重新登录。</p><div className="team-actions"><Action onClick={()=>setSwitchAccount(false)}>取消</Action><Action primary onClick={onLogout}>退出并切换</Action></div></Modal>}
      <PersonalSettings onLogout={onLogout} open={!!prefs} initialTab={prefs} close={()=>setPrefs("")}/>
      {view!=="inbox"&&!isLibrary&&!issueId&&<WorkPatrolPanel
        key={workspace.id} manage={people.role==="owner" || people.role==="admin"}
        onSettings={()=>to({view:"settings",section:"work-patrol"})}
        onInbox={()=>to({view:"inbox"})}
      />}
      <WorkspaceSearch/>
      <ModuleRail
        view={view}
        workspaceSlug={workspace.slug}
        userId={user.id}
        account={{
          label: selfLabel,
          open: accountMenu,
          setOpen: setAccountMenu,
          popupRef: accountPopup,
          entryRef: accountEntry,
          onSwitch: ()=>{setSwitchAccount(true);setAccountMenu(false)},
          onSettings: ()=>{setPrefs("账户管理");setAccountMenu(false)},
          onHelp: ()=>{setPrefs("帮助与反馈");setAccountMenu(false)},
        }}
      />
      {view!=="inbox"&&!isLibrary&&!collapsed&&<aside className="wb-sidebar" id="mw-workspace-sidebar">
        <SidebarResize side="left" controls="mw-workspace-sidebar" setWidth={rail.setWidth} save={rail.save}/>
            <div className="mw-sidebar-tools" role="group" aria-label="侧栏工具">
              <button type="button" aria-label="搜索会话与任务" onClick={event=>window.dispatchEvent(new CustomEvent("mw:search",{detail:event.currentTarget}))}><Search size={15}/></button>
              <button type="button" aria-label="收起侧栏" onClick={()=>{if(window.innerWidth>760)wideCollapsed.current=true;setCollapsed(true)}}><PanelLeftClose size={15}/></button>
            </div>
            <button aria-label="新建会话" className="wb-new" data-guide-target="nav-new" onClick={() => to({ view: "workbench" })}>
              <CirclePlus size={18} />
              新建会话
            </button>
            <WorkspaceNavigation key={workspace.id+user.id} view={view} issueId={issueId} showTasks={entries.has("tasks")} show={entry=>entries.has(entry)} pins={data?.pins||[]}/>
      </aside>}
      {showEmptyHomeToolbar && <div className="wb-team-toolbar" aria-label="团队工具">
        <button type="button" onClick={event=>window.dispatchEvent(new CustomEvent("mw:search",{detail:event.currentTarget}))}><Search size={15}/>搜索<kbd>⌘K</kbd></button>
        <ExperienceGuideTrigger onOpen={()=>setExperienceGuide(true)} hasProgress={guideProgress}/>
        <button type="button" className="wb-team-work-status" data-ready={assistantReady || undefined} title="查看运行机器与执行器状态" onClick={openRuntimeSettings}><i/>{assistantReady ? "团队助手 · 云端在线" : data ? "团队助手 · 待连接" : "团队助手 · 连接中"}</button>
      </div>}
      <main className={"wb-main"+(home?" wb-home":"")+(showEmptyHomeToolbar?" wb-main--with-toolbar":"")}>
        {isLibrary ? (
          children
        ) : !showing ? (
          <>
            {params.get("return") && (
              <Action
                onClick={() =>
                  navigate(`/team/${workspace.slug}?${params.get("return")}`)
                }
              >
                <ArrowLeft size={15} />
                {text("wb.back")}
              </Action>
            )}
            {children}
          </>
        ) : homeTask ? (
          <div className="wb-home-task-wrap">
            <section className="wb-welcome"><div className="wb-home-title"><img src={brandMark} alt="Work"/><h1>Mobile熠动，Work智简</h1></div><p>一个人的灵感，一群人的成果。</p></section>
            <WorkbenchTaskComposer key={`${workspace.id}:${user.id}`} onClose={()=>to({view:"workbench"})} onCreated={id=>navigate("/team/"+workspace.slug+"/issue/"+id)}/>
            {homePrompts}
          </div>
        ) : (
          <div className={isPrivateWork ? "wb-conversation v3-room" : "wb-workspace-layout"}>
            <div className={isPrivateWork ? "room-main" : "wb-workspace-layout"}>
            {isPrivateWork && <ConversationHeader
              title={data?.conversations.find(value => value.id === conversation)?.title || "Work"}
              panel={openConversationPanel === "search" || openConversationPanel === "work" ? openConversationPanel : ""}
              actions={<>
                <ConversationPeople name={selfLabel} agent="团队助手" open={openConversationPanel==="settings"} onClick={()=>setConversationPanel(openConversationPanel==="settings" ? null : {id:conversation,panel:"settings"})}/>
                <button type="button" aria-label="会话设置" title="会话设置" aria-expanded={openConversationPanel==="settings"} onClick={()=>setConversationPanel(openConversationPanel==="settings" ? null : {id:conversation,panel:"settings"})}><Settings size={17}/></button>
                {conversationBoards.length > 0 && <button type="button" aria-label="视图预览" title="视图预览" aria-expanded={!!selectedBoard}
                  onClick={() => selectedBoard ? setBoardPreview(null) : openBoard(conversationBoards.at(-1)!.id)}><PanelsTopLeft size={17}/></button>}
              </>}
              onPanel={panel => setConversationPanel(openConversationPanel === panel ? null : {id:conversation, panel})}
            />}
            <div className={isPrivateWork ? "wb-chat-content room-history" : "wb-chat-content"}
              ref={isPrivateWork ? chatHistory : undefined}
              onScroll={isPrivateWork ? event => {
                const el = event.currentTarget;
                followChat.current = el.scrollHeight - el.clientHeight - el.scrollTop < 64;
              } : undefined}>
              <Failure
                error={
                  state.error ||
                  send.error ||
                  pinAction.error ||
                  refresh.error ||
                  remove.error
                }
              />
              {!data && state.isPending && <p>{text("loading")}</p>}
              {pin ? (
                <>
                  <div className="wb-pin-toolbar">
                    <span>
                      <PinIcon size={16} />
                      {text("wb.liveView")}
                    </span>
                    <button type="button" className="wb-result-action"
                      disabled={
                        pin.status === "refreshing" || refresh.isPending || !data?.modelReady
                      }
                      onClick={() => refresh.mutate({id:pin.id,force:true})}
                    >
                      <RefreshCw size={15} />
                      {text(pin.status === "refreshing" || refresh.isPending ? "wb.refreshBusy" : "wb.refresh")}
                    </button>
                    <button type="button" className="wb-result-action"
                      onClick={() => {
                        setDraft(pin.intent);
                        sessionStorage.setItem(draftKey, pin.intent);
                        sessionStorage.removeItem(`mobilework.workbench.scope:${scope}:pin:${pin.id}`);
                        setParams({ view: "workbench", sourcePin: pin.id });
                      }}
                    >
                      {text("wb.adjust")}
                    </button>
                    <label>版本 <select aria-label="视图版本" value={pinRevision ?? ""} onChange={e=>setPinRevision(e.target.value ? Number(e.target.value) : null)}>
                      <option value="">当前版本</option>{history.data?.map(v=><option key={v.revision} value={v.revision}>V{v.revision}</option>)}
                    </select></label><Failure error={history.error}/>
                    <button type="button" className="wb-result-action" onClick={() => remove.mutate(pin.id)}>
                      <Trash2 size={15} />
                      {text("wb.unpin")}
                    </button>
                  </div>
                  {runtimeNotice && <p role="status">{runtimeNotice}</p>}
                  {pin.status === "refreshing" && (
                    <p className="wb-progress" role="status"><span className="wb-progress-live"><span className="wb-building-dot" aria-hidden="true" /><span className="wb-progress-label">{text("wb.refreshing")}</span></span></p>
                  )}
                  {pin.status !== "refreshing" && pin.error && <p role="alert" className="wb-answer-failure">{text("wb.refreshFailed")}</p>}
                  {pin.status === "ready" && pin.result?.fingerprint === pin.refreshKey && refresh.data?.id === pin.id && refresh.data.status === "ready" && !refresh.isPending && <p role="status">{text("wb.upToDate")}</p>}
                  {pinResult && (
                    <View
                      key={`pin:${pin.id}:${pinRevision}`}
                      result={pinResult}
                      onStateChange={(id, state) => {
                        const key = `pin:${pin.id}`;
                        layoutStates.current[key] = {
                          ...layoutStates.current[key],
                          [id]: state,
                        };
                      }}
                      onEvidence={setEvidence}
                      onEntity={openEvidence}
                      onFollowUp={prefill}
                    />
                  )}
                </>
              ) : pinID ? (
                data && <section className="team-welcome"><h2>这个视图已取消固定或不可访问</h2><Action onClick={()=>to({view:"workbench"})}>返回首页</Action></section>
              ) : conversation ? (
                <div className="wb-messages">
                  {data?.messages.map((m) => (
                    <section key={m.id} id={"work-message-"+m.id} tabIndex={-1}>
                      <div className="wb-user-turn"><header><strong>{selfLabel}</strong><time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",hour12:false})}</time></header><div className="wb-question"><TeamMarkdown content={m.prompt} images={false}/>{m.files?.map(f=><button key={f.id} onClick={()=>to({view:"files",file:f.id})}><Paperclip size={14}/>{f.filename}</button>)}</div></div>
                      <div className="wb-assistant-turn"><header><img src={workAvatar} alt=""/><strong>团队助手</strong><time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",hour12:false})}</time></header><div className="wb-assistant-body">
                      {m.status === "running" && (
                        <div className="wb-progress" role="status" aria-live="polite">
                          <span className="wb-progress-live">
                            <span className="wb-building-dot" aria-hidden="true" />
                            <span className="wb-progress-label">{progress || m.progress || text("wb.working")}</span>
                          </span>
                          <button type="button" className="wb-progress-stop" onClick={() => cancelRun.mutate(m.id)}>
                            {text("wb.cancel")}
                          </button>
                        </div>
                      )}
                      <AnswerOutcome
                        failed={m.status !== "running" && m.status !== "completed"}
                        hasBody={hasAnswerBody(m.result)}
                        detail={m.status === "failed" ? m.error : undefined}
                        notice={text(m.status === "cancelled" ? "wb.answerStopped" : m.status === "interrupted" ? "wb.answerInterrupted" : hasAnswerBody(m.result) ? "wb.answerPartial" : "wb.answerFailed")}
                        retryLabel={text("wb.answerRetry")}
                        retryDisabled={send.isPending || !!active || !(m.sourceViewId ? data?.modelReady : assistantReady)}
                        onRetry={() => send.mutate({retry:m})}
                      >
                      {m.result && (
                        <CollapsibleAnswer className="wb-collapsible-answer">
                          {canPreviewAnswer(m) && !selectedBoard && <button type="button" className="wb-view-open" onClick={() => openBoard(m.id)}><PanelRightOpen size={14}/>在侧栏查看</button>}
                          {canPreviewAnswer(m) && selectedBoard ? <>
                            {/* Board lives in the right rail; keep the chat text here. */}
                            {selectedBoard.id === m.id && !!m.result.markdown?.trim() && (
                              <TeamMarkdown content={m.result.markdown} images={false} />
                            )}
                            <ConversationViewCard message={m}
                              versions={boardVersions.filter(version => boardKey(version) === boardKey(m))} onOpen={() => openBoard(m.id)}/>
                          </> : <View
                            key={`message:${m.id}`}
                            result={m.result}
                            generating={m.status === "running"}
                            onStateChange={(id, state) => {
                              const key = `message:${m.id}`;
                              layoutStates.current[key] = {
                                ...layoutStates.current[key],
                                [id]: state,
                              };
                            }}
                            onEvidence={setEvidence}
                            onEntity={openEvidence}
                            onFollowUp={prefill}
                            boardActions={canPinAnswer(m) && <>
                              <button type="button" className="wb-result-action" disabled={pinAction.isPending} onClick={() => pinAction.mutate({ messageId: m.id })}>
                                <PinIcon size={15} />
                                {text("wb.pin")}
                              </button>
                              {source?.projectId === m.projectId && (
                                <button type="button" className="wb-result-action" disabled={pinAction.isPending} onClick={() => pinAction.mutate({ messageId: m.id, replace: true })}>
                                  {text("wb.replacePin")}
                                </button>
                              )}
                            </>}
                          />}
                          {m.status === "completed" && m.result.action && <WorkAction kind={m.result.action} message={m.id} prompt={m.prompt}/>}
                        </CollapsibleAnswer>
                      )}
                      </AnswerOutcome>
                      </div></div>
                    </section>
                  ))}
                </div>
              ) : params.get("from")==="agent" ? <section className="wb-messages"><h1>Work</h1></section> : (
                <section className="wb-welcome">
                  <div className="wb-home-title"><img src={brandMark} alt="Work"/><h1>Mobile熠动，Work智简</h1></div>
                  <p>一个人的灵感，一群人的成果。</p>
                </section>
              )}
            </div>
            {roomInvite?.draftKey === draftKey && (
              <InviteCard mode={conversation?"upgrade":"create"} names={[...roomInvite.targets.map(target=>target.label),...(mentionsWork(draft)?["团队助手"]:[])].join("、")}
                pending={send.isPending} blocked={!!conversation && !roomInvite.preview}
                onCancel={()=>{setRoomInvite(null);send.reset();composerInput.current?.focus();}}
                onNew={()=>send.mutate({invite:"new"})} onConfirm={()=>send.mutate({invite:"share"})}>
                {!!roomInvite.preview?.sources?.length && <p role="alert">引用私密群聊：{roomInvite.preview.sources.map(source=>source.title).join("、")}。确认后，新参与者可看到对话中的相关引用。</p>}
                {roomInvite.previewError && <p role="alert">{roomInvite.previewError}</p>}
                <Failure error={send.error}/>
              </InviteCard>
            )}
            {!pinID && (
              <ConversationComposer
                as="form" className="wb-composer"
                id={home ? "wb-new-chat-panel" : undefined}
                onDragOver={e=>e.preventDefault()}
                onDrop={e=>{e.preventDefault();addFiles(Array.from(e.dataTransfer.files))}}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (canSend) send.mutate(undefined);
                }}
              >
                <HomeComposerBody home={home}>
                {home&&<div className="wb-home-creation-header"><CreationTabs task={false} change={task=>{
                  if(task){to({view:"workbench",compose:"task"});return;}
                  // Stay on the team hash route; never hand control to the DSH /session shell.
                  to({view:"workbench"});
                  requestAnimationFrame(()=>composerInput.current?.focus());
                }}/></div>}
                <input type="file" multiple hidden ref={selectFiles} aria-label="添加会话附件" onChange={e=>{addFiles(Array.from(e.target.files||[]));e.target.value=""}}/>
                {attachmentError&&<p role="alert">{attachmentError}</p>}
                {uploads.length>0 && <div className="wb-input-files">{uploads.map(f=><button type="button" key={f.key} onClick={()=>setUploads(uploads.filter(row=>row.key!==f.key))} aria-label={"移除 "+f.file.name}><Paperclip size={13}/>{f.file.name}<X size={13}/></button>)}</div>}
                {editingBoard && <div className="wb-view-edit-context"><PanelsTopLeft size={14}/><span>正在修改视图：<strong>{editingBoard.result?.view.title}</strong></span>
                  <button type="button" aria-label="取消修改视图" onClick={() => setEditBoard(null)}><X size={14}/></button></div>}
                <textarea
                  ref={composerInput}
                  aria-label={text("wb.placeholder")}
                  value={draft}
                  placeholder={home || isPrivateWork ? "今天帮你做些什么？输入 @ 可拉同事或智能体协作" : text("wb.placeholder")}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    if(home || isPrivateWork)composerMentions.read(e.currentTarget);
                    sessionStorage.setItem(draftKey, e.target.value);
                  }}
                  onPaste={(e) => {
                    const pasted=Array.from(e.clipboardData?.files||[]).filter(f=>f.type.startsWith("image/"));
                    if(!pasted.length)return;
                    e.preventDefault();
                    addFiles(pasted);
                  }}
                  onKeyDown={(e) => {
                    if(composerMentions.keyboard(e))return;
                    if(home && !draft && e.key==="ArrowRight"){e.preventDefault();suggest();return}
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      if (canSend)
                        send.mutate(undefined);
                    }
                  }}
                />

                {(canExpandComposer || composerExpanded) && (
                  <button type="button" className="wb-composer-expand"
                    aria-expanded={composerExpanded}
                    onClick={() => setComposerExpanded((previous) => !previous)}>
                    {text(composerExpanded ? "wb.collapseInput" : "wb.expandInput")}
                  </button>
                )}
                <ConversationTools className="wb-composer-actions">
                  <button type="button" aria-label="选择附件" onClick={()=>selectFiles.current?.click()}><Plus size={17}/></button>
                  {(home || isPrivateWork) && <button type="button" aria-label="选择伙伴" aria-expanded={composerMentions.open} data-guide-target="mention" onClick={showPartners}><AtSign size={17}/></button>}
                  {isPrivateWork && <button type="button" className="mw-composer-action" onClick={prepareTask}><ListTodo size={15}/>转为任务</button>}
                  <button className="wb-send" aria-label={text("wb.send")} data-guide-target={home?"send":undefined} disabled={!canSend}><ConversationSendGlyph/></button>
                </ConversationTools>
                {composerMentions.menu}
                </HomeComposerBody>
                <div data-guide-target={home?"scope":undefined}><WorkScopePicker key={composerScopeKey} value={composerScope} onChange={selectScope}
                  projects={scopeProjects.data?.projects ?? []} loading={scopeProjects.isPending}
                  error={scopeProjects.error} unavailable={sourceUnavailable || (projectUnavailable && !scopeProjects.isPending)} teamHome={home || isPrivateWork} /></div>
                {((!home && !isPrivateWork) || overLimit) && <div className="wb-composer-caption"><ComposerCharHint value={draft} max={composerMax}/></div>}
                {!isPrivateWork && (runtimeNotice || data?.mock) && (
                  <small className="wb-model-status" role="status">
                    <span>{runtimeNotice || "Work · Mock 模型适配器"}</span>
                    {!assistantReady && <>
                      {" "}
                      <button type="button" className="wb-inline-link" onClick={openRuntimeSettings}>查看运行时</button>
                    </>}
                  </small>
                )}
              </ConversationComposer>
            )}
            {isPrivateWork&&<div className="mw-work-caption"><span>{runtimeNotice || "团队助手与你一起，把想法变成成果"}</span><span>Enter 发送 · Shift Enter 换行</span></div>}
            {home&&<div className="wb-home-guides"><span><img src={workAvatar} alt=""/>直接提问，与团队助手一起工作</span><i/><button onClick={showPartners}><Users size={15}/>@ 一位伙伴私聊，多位伙伴群聊<ChevronRight size={12}/></button></div>}
            {homePrompts}
            </div>
            {isPrivateWork && selectedBoard?.result && <ConversationViewPreview boards={conversationBoards} versions={selectedVersions} selected={selectedBoard}
              onSelect={openBoard} error={boardError || (send.error?.message ?? "")} generating={selectedBoard.status === "running" || previewRequest?.revision === true}
              onPin={() => pinAction.mutate({messageId:(selectedVersions.at(-1) ?? selectedBoard).id})} pinDisabled={pinAction.isPending || !canPinAnswer(selectedVersions.at(-1) ?? selectedBoard)}
              onRefresh={() => send.mutate({regenerate:selectedVersions.at(-1) ?? selectedBoard})}
              refreshDisabled={!!active || send.isPending || !data?.modelReady}
              onEdit={() => {
                selectScope({projectId:selectedBoard.projectId, permission:selectedBoard.permission});
                setEditBoard({conversation, message:selectedBoard.id});
                composerInput.current?.focus();
              }}>
              {/* Side rail is the board surface only — chat keeps the prose message. */}
              <DynamicView
                key={selectedBoard.id}
                result={selectedBoard.result}
                generating={selectedBoard.status === "running"}
                onEvidence={setEvidence}
                onEntity={openEvidence}
                onFollowUp={prefill}
              />
            </ConversationViewPreview>}
            {isPrivateWork && openConversationPanel === "search" && <RoomSearch key={conversation} ws={workspace.id} id={conversation}
              contextKind="workbench" close={() => setConversationPanel(null)}
              privateMessages={[
                ...(data?.messages ?? []).map(message=>({id:message.id,title:message.prompt,kind:"message" as const})),
                ...(conversationSettings.data?.tasks ?? []).map(task=>({id:task.id,title:task.title,kind:"issue" as const})),
              ]}
              onMessage={id => {
                const entry = document.getElementById("work-message-" + id);
                entry?.scrollIntoView({block:"center"}); entry?.focus({preventScroll:true});
              }} openIssue={id => navigate("/team/"+workspace.slug+"/issue/"+id)} />}
            {isPrivateWork && openConversationPanel === "work" && <SidePanel key={conversation} ws={workspace.id} id={conversation}
              kind="workbench" onReply={text=>{prefill(draft.trim()?`${draft}\n${text}`:text);requestAnimationFrame(()=>composerInput.current?.focus())}}
              context={{ title: conversationName || data?.conversations.find(value=>value.id===conversation)?.title || "Work" }}
              close={() => setConversationPanel(null)}/>}
            {isPrivateWork && openConversationPanel === "settings" && <ConversationManagement settings close={()=>setConversationPanel(null)}>
              <ConversationInformation title={conversationName??data?.conversations.find(value=>value.id===conversation)?.title??"Work"}
                onTitleChange={setConversationName} onSave={()=>{if(conversationName?.trim()&&conversationName.trim()!==conversationSettings.data?.title&&!renameConversation.isPending)renameConversation.mutate();}}
                disabled={renameConversation.isPending} hint="仅你可以打开私聊" onCopy={()=>void navigator.clipboard.writeText(location.href)}/>
              <ConversationProject value={composerScope.projectId} projects={scopeProjects.data?.projects||[]} disabled={scopeProjects.isPending||createSettingsProject.isPending}
                onChange={projectId=>selectScope({...composerScope,projectId})} newProject={settingsProject} onNewProject={setSettingsProject} onCreate={()=>createSettingsProject.mutate()}/>
              <ConversationMemberList name={selfLabel} agent="团队助手" agentRole="云端默认助手"><p className="room-invite-hint">提及一位伙伴将单独私聊。多人群聊可选择是否分享历史。</p><button type="button" className="room-setting-action" onClick={()=>{setConversationPanel(null);composerMentions.show("member");}}>邀请成员<Plus size={14}/></button></ConversationMemberList>
              <section><h3><ListTodo size={16}/>从此会话创建的任务</h3>{conversationSettings.data?.tasks.map(task=><button type="button" className="room-setting-task" key={task.id} onClick={()=>navigate(`/team/${workspace.slug}/issue/${task.id}`)}>{task.title}</button>)}
                  <button type="button" className="room-setting-action" onClick={()=>{setConversationPanel(null);prepareTask();}}>将讨论整理为任务<Plus size={14}/></button></section>
              <details className="mw-conversation-config"><summary>Work 配置</summary><WorkScopePicker value={composerScope} onChange={selectScope} projects={scopeProjects.data?.projects ?? []} loading={scopeProjects.isPending} error={scopeProjects.error} unavailable={projectUnavailable || sourceUnavailable}/></details>
              <Failure error={renameConversation.error||createSettingsProject.error||conversationSettings.error}/>
            </ConversationManagement>}
          </div>
        )}
      </main>
      {evidence && (
          <Modal title={text("wb.evidence")} onClose={() => setEvidence(null)}>
            <EvidenceDetails key={evidence.id} evidence={evidence} onOpen={() => openEvidence(evidence)} />
          </Modal>
        )}
      {runnerPairOpen && (
        <RunnerPairModal
          manage={canManageRuntime}
          close={() => setRunnerPairOpen(false)}
          onClaimed={() => {
            void refreshState();
          }}
        />
      )}
    </div>
  );
}
