import { useQuery } from "@tanstack/react-query";
import {
  blueprintDraftSchema,
  blueprintNodeSchema,
  blueprintEdgeSchema,
  blueprintGraphSchema,
} from "@multica/core/types/project-blueprint";
import {
  displayProjectRequirements,
  importProjectRequirements,
} from "./project-requirements";
import { allProjectIssues } from "./project-issues";
import { ProjectChangeDetails } from "./project-change-details";
import { ProjectPlanning, ProjectStart } from "./project-planning";
import { SidePanel } from "./work-tools";
import { BlueprintCancellations } from "./blueprint-cancellation";
import { useEffect, useId, useRef, useState } from "react";
import { Bot, CircleAlert, FileCheck, Sparkles, Play, Plus, Undo2, Redo2, Maximize, LayoutGrid, Link2, History, Trash2, GitBranch, Save, Check, UserRound, ZoomIn, ZoomOut } from "lucide-react";
import { ApiError } from "@multica/core/api";
import type {
  BlueprintDraft,
  BlueprintGraph,
  BlueprintNode,
  BlueprintPreview,
  BlueprintVersion,
  PublishBlueprintRequest,
} from "@multica/core/types/project-blueprint";
import type { Issue, Project } from "@multica/core/types";
import { teamApi, text, useTeam, useTeamAction, useTeamQuery } from "./client";
import {
  Action,
  Empty,
  Failure,
  PlanFailure,
  Field,
  Input,
  Modal,
  Picker,
  SearchPicker,
  Status,
  Textarea,
} from "./ui";
import { useTeamPeople } from "./tasks";
import { useIssueDelivery } from "./issue-delivery";
import { readTaskOwnerId } from "./task-roles";
import {
  blueprintCard,
  isNewerDraftRevision,
  describeChanges,
  emptyGraph,
  graphEqual,
  planEqual,
  layoutGraph,
  mergeGraphs,
  newNode,
  validEdge,
  type MergeConflict,
} from "./blueprint-model";

type Point = { x: number; y: number };
type NodeDrag = { kind: "node"; id: string; position: Point; scale: number };
type CanvasGesture = { pointerId: number; start: Point } & (
  | NodeDrag
  | { kind: "pan"; pan: Point }
  | { kind: "box" }
);

function draggedPosition(drag: CanvasGesture & NodeDrag, x: number, y: number): Point {
  return {
    x: Math.max(0, drag.position.x + (x - drag.start.x) / drag.scale),
    y: Math.max(0, drag.position.y + (y - drag.start.y) / drag.scale),
  };
}

type ConflictState = {
  base: BlueprintGraph;
  local: BlueprintGraph;
  remote: BlueprintDraft;
  conflicts: MergeConflict[];
};
export function BlueprintEditor({
  project,
  issues,
  canPublish,
  onOpen,
  focusIssue,
}: {
  project: Project;
  issues: Issue[];
  canPublish: boolean;
  onOpen: (id: string) => void;
  focusIssue?: string | null;
}) {
  const { user, workspace } = useTeam();
  const people = useTeamPeople();
  const draftQuery = useTeamQuery(["blueprint", project.id, "draft"], () =>
    teamApi.getBlueprintDraft(project.id),
  );
  const versionsQuery = useTeamQuery(
    ["blueprint", project.id, "versions"],
    () => teamApi.listBlueprintVersions(project.id),
  );
  const versions = versionsQuery.data?.versions || [],
    current = versions[0];
  const startState = useTeamQuery(["blueprint", project.id, "start"], () =>
    teamApi.getProjectStartState(project.id), !!current,
  );
  const arrowId = useId();
  const [draft, setDraft] = useState<BlueprintDraft | null>(null),
    [graph, setGraph] = useState<BlueprintGraph>(emptyGraph);
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const baseRef = useRef<BlueprintDraft | null>(null),
    savingRef = useRef(false),
    recoveryRead = useRef(false);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState<unknown>(null),
    [conflict, setConflict] = useState<ConflictState | null>(null);
  const [choices, setChoices] = useState<Record<string, "local" | "remote">>(
    {},
  );
  const [multiSelected, setMultiSelected] = useState<string[]>([]);
  const [boxSelect, setBoxSelect] = useState(false);
  const [selectionBox, setSelectionBox] = useState<{
    x: number;
    y: number;
    endX: number;
    endY: number;
  } | null>(null);
  const [selected, setSelected] = useState(""),
    [edgeID, setEdgeID] = useState(""),
    [connectFrom, setConnectFrom] = useState("");
  const [adding, setAdding] = useState(false),
    [search, setSearch] = useState("");
  const [history, setHistory] = useState<
      { before: BlueprintGraph; after: BlueprintGraph }[]
    >([]),
    [redo, setRedo] = useState<
      { before: BlueprintGraph; after: BlueprintGraph }[]
    >([]);
  const reviewTrigger = useRef<HTMLElement | null>(null);
  const publishReason = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState<BlueprintPreview | null>(null),
    [publishBody, setPublishBody] = useState<PublishBlueprintRequest | null>(
      null,
    ),
    [reason, setReason] = useState("");
  const [remotePublished, setRemotePublished] = useState<BlueprintDraft | null>(
    null,
  );
  const [fullscreen,setFullscreen]=useState(false);
  useEffect(()=>{
    if(!fullscreen)return;
    const exit=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!e.defaultPrevented)setFullscreen(false)};
    window.addEventListener("keydown",exit);
    return ()=>window.removeEventListener("keydown",exit);
  },[fullscreen]);
  const [proposal,setProposal]=useState<{id:string;revision:number;prompt:string}>();
  const [planning, setPlanning] = useState<{prompt:string}>(),
    [sidechat, setSidechat] = useState(false),
    [starting, setStarting] = useState(false);
  const [showHistory, setShowHistory] = useState(false),
    [viewVersion, setViewVersion] = useState<BlueprintVersion | null>(null);
  const [zoom, setZoom] = useState(1),
    [pan, setPan] = useState({ x: 20, y: 20 });
  const canvas = useRef<HTMLDivElement>(null);
  const gesture = useRef<CanvasGesture | null>(null);
  const [nodePreview, setNodePreview] = useState<{id: string; position: Point} | null>(null);
  function cancelGesture(pointerId: number) {
    const active = gesture.current;
    if (!active || active.pointerId !== pointerId) return;
    gesture.current = null;
    if (active.kind === "pan") setPan(active.pan);
    setNodePreview(null);
    setSelectionBox(null);
  }
  const canEditDraft = draft?.status === "active" && canPublish;
  const generated=useQuery({
    queryKey:["team",workspace.id,"blueprint",project.id,"private-preview",proposal?.id],
    enabled:!!proposal,
    retry:false,
    queryFn:async()=>{
      if(!proposal) return null;
      const {requests}=await teamApi.listProjectPlanning(project.id);
      const plan=requests.find(r=>r.id===proposal.id && r.private);
      if(!plan) throw Error("当前规划请求不可访问");
      if(plan.status==="queued" || plan.status==="running") return null;
      if(plan.status!=="succeeded" || !plan.result) throw Error(plan.error || "未能生成蓝图草稿");
      const changes=plan.result.changes.map(change=>change.id);
      if(!changes.length) throw Error(plan.result.questions?.join("；") || "没有可预览的变更");
      const graph=await teamApi.previewProjectSuggestion(project.id,plan.id,changes,proposal.revision);
      return {graph,changes};
    },
    refetchInterval:query=>query.state.status==="success" && !query.state.data ? 1500 : false,
  });
  // A private suggestion must never enter autosave, undo history or publication before adoption.
  const previewGraph=proposal && draft?.revision===proposal.revision && !conflict && !remotePublished ? generated.data?.graph : undefined;
  const editable = canEditDraft && !viewVersion && !proposal;
  const displayedAuthor = viewVersion?.published_by ?? (canEditDraft ? draft.updated_by : current?.published_by || project.lead_id);
  const unpublished =
    !!current && draft?.status === "active" && !planEqual(graph, current.graph);
  const dirty = !!draft && !graphEqual(graph, baseRef.current?.graph);
  const visiblePlan =
    viewVersion?.graph || previewGraph ||
    (draft?.status === "active" ? graph : current?.graph) ||
    emptyGraph();
  // Pointer previews never enter draft recovery, undo history or autosave.
  const displayed = editable && nodePreview ? {
    ...visiblePlan,
    nodes: visiblePlan.nodes.map(n => n.id === nodePreview.id ? {...n, position: nodePreview.position} : n),
  } : visiblePlan;
  const node = displayed.nodes.find((n) => n.id === selected),
    edge = displayed.edges.find((e) => e.id === edgeID);
  const liveGates = !viewVersion && !previewGraph && !unpublished && !!current
    && startState.data?.version === current.number;
  const issuesById = new Map(issues.map(issue => [issue.id, issue]));
  const nodesById = new Map(displayed.nodes.map(node => [node.id, node]));
  const startById = new Map(liveGates ? startState.data?.items.map(item => [item.issue_id, item] as const) : []);
  const selectedIssue = node && issuesById.get(node.issue_id);
  const selectedOwner = selectedIssue && readTaskOwnerId(selectedIssue, "");
  const selectedReason = node && startById.get(node.issue_id)?.reason;
  const selectedDelivery = useIssueDelivery(node?.issue_id || "", !!selectedIssue && !viewVersion && !previewGraph);
  const latestDelivery = selectedDelivery.data?.versions[0];
  const deliveryLabel = latestDelivery?.decision === "approved" ? "验收通过"
    : latestDelivery?.decision === "completed" ? "已完成交付"
    : latestDelivery?.decision === "returned" ? "已打回" : "已提交交付";
  const focusedIssue = useRef<string | null>(null);
  const targetNode = focusIssue && displayed.nodes.find(n => n.issue_id === focusIssue);
  useEffect(() => {
    if (!focusIssue) {
      focusedIssue.current = null;
      return;
    }
    if (!targetNode || !canvas.current || focusedIssue.current === focusIssue) return;
    focusedIssue.current = focusIssue;
    setMultiSelected([]);
    setEdgeID("");
    setSelected(targetNode.id);
    setPan({x:40 - targetNode.position.x * zoom, y:40 - targetNode.position.y * zoom});
  }, [focusIssue, targetNode, zoom]);
  const synced = (d: BlueprintDraft) => {
    baseRef.current = d;
    setDraft(d);
    graphRef.current = d.graph;
    setGraph(d.graph);
    setRemotePublished(null);
  };
  useEffect(() => {
    const remote = draftQuery.data?.draft;
    if (!remote || savingRef.current || conflict) return;
    if (!recoveryRead.current) {
      recoveryRead.current = true;
      const key = `mw.blueprint.recovery:${user.id}:${project.id}`;
      try {
        const raw = sessionStorage.getItem(key);
        if (raw && remote.status === "active") {
          const stored = JSON.parse(raw);
          const base = blueprintDraftSchema.parse(stored.base);
          const local = blueprintGraphSchema.parse(stored.graph);
          const merged = mergeGraphs(base.graph, local, remote.graph);
          baseRef.current = remote;
          setDraft(remote);
          setGraph(merged.graph);
          if (merged.conflicts.length)
            setConflict({
              base: base.graph,
              local,
              remote,
              conflicts: merged.conflicts,
            });
          return;
        }
      } catch {
        setError(new Error(text("project.recoveryInvalid")));
      }
    }
    const base = baseRef.current;
    // Ignore responses fetched before our last acknowledged save or new draft.
    if (!isNewerDraftRevision(base, remote)) return;
    if (
      base &&
      remote.status !== "active" &&
      !graphEqual(graphRef.current, base.graph)
    ) {
      setRemotePublished(remote);
      return;
    }
    if (!base || graphEqual(graphRef.current, base.graph)) {
      if (!base || remote.revision !== base.revision) synced(remote);
      return;
    }
    if (remote.revision > base.revision) {
      const merged = mergeGraphs(base.graph, graphRef.current, remote.graph);
      if (merged.conflicts.length)
        setConflict({
          base: base.graph,
          local: graphRef.current,
          remote,
          conflicts: merged.conflicts,
        });
      else {
        baseRef.current = remote;
        setDraft(remote);
        setGraph(merged.graph);
      }
    }
  }, [draftQuery.data, conflict]);
  async function save(refreshBaseline = false): Promise<BlueprintDraft | null> {
    const base = baseRef.current;
    if (
      !base ||
      savingRef.current ||
      conflict ||
      (!refreshBaseline && graphEqual(graphRef.current, base.graph))
    )
      return base;
    const submitted = graphRef.current;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const saved = await teamApi.saveBlueprintDraft(
        project.id,
        base.revision,
        submitted,
        refreshBaseline,
      );
      const latest = graphRef.current;
      baseRef.current = saved;
      setDraft(saved);
      const merged = mergeGraphs(submitted, latest, saved.graph);
      if (merged.conflicts.length) {
        setConflict({ base: submitted, local: latest, remote: saved, conflicts: merged.conflicts });
        return null;
      }
      if (refreshBaseline && !graphEqual(latest, merged.graph)) {
        setHistory(h => [...h, { before: latest, after: merged.graph }]);
        setRedo([]);
      }
      graphRef.current = merged.graph;
      setGraph(merged.graph);
      return saved;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        let remote: BlueprintDraft | null | undefined;
        try {
          remote = (await teamApi.getBlueprintDraft(project.id)).draft;
        } catch (recoveryError) {
          setError(recoveryError);
          return null;
        }
        if (!remote) setError(e);
        if (remote) {
          if (remote.revision === base.revision && remote.status === "active") {
            setError(e);
            return null;
          }
          if (remote.status !== "active") {
            setRemotePublished(remote);
            return null;
          }
          const merged = mergeGraphs(
            base.graph,
            graphRef.current,
            remote.graph,
          );
          if (merged.conflicts.length)
            setConflict({
              base: base.graph,
              local: graphRef.current,
              remote,
              conflicts: merged.conflicts,
            });
          else {
            baseRef.current = remote;
            setDraft(remote);
            setGraph(merged.graph);
          }
        }
      } else setError(e);
      return null;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  useEffect(() => {
    if (!dirty || !canEditDraft || conflict || remotePublished || error || saving)
      return;
    const timer = setTimeout(() => void save(), 700);
    return () => clearTimeout(timer);
  }, [graph, draft, canEditDraft, conflict, remotePublished, error, saving]);
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (
        baseRef.current &&
        !graphEqual(graphRef.current, baseRef.current.graph)
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);
  // Recovery copies contain only this explicitly opened project and are never shared server facts.
  useEffect(() => {
    const key = `mw.blueprint.recovery:${user.id}:${project.id}`;
    if (conflict)
      sessionStorage.setItem(
        key,
        JSON.stringify({
          base: { ...conflict.remote, graph: conflict.base },
          graph: conflict.local,
        }),
      );
    else if (dirty)
      sessionStorage.setItem(
        key,
        JSON.stringify({ base: baseRef.current, graph }),
      );
    else if (draft) sessionStorage.removeItem(key);
  }, [graph, dirty, draft, conflict, user.id, project.id]);
  function conflictLabel(path: string) {
    if (!conflict) return "";
    const [kind, id, field] = path.split(".");
    const graphs = [conflict.local, conflict.remote.graph, conflict.base];
    const fields: Record<string, string> = {
      title: "title",
      requirements: "requirements",
      assignee_id: "assignee",
      assignee_type: "assignee",
      due_date: "dueDate",
    };
    if (kind === "nodes") {
      const n = graphs.flatMap((g) => g.nodes).find((n) => n.id === id);
      return `${n?.title || text("project.title")}${fields[field] ? ` · ${text(`project.${fields[field]}`)}` : ""}`;
    }
    const edge = graphs.flatMap((g) => g.edges).find((e) => e.id === id);
    const label = (nodeID: string) =>
      graphs.flatMap((g) => g.nodes).find((n) => n.id === nodeID)?.title || "?";
    return edge
      ? `${label(edge.from)} → ${label(edge.to)} · ${text("project.dependency")}`
      : text("project.dependency");
  }
  function conflictValue(path: string, value: unknown): string {
    if (value === undefined) return text("project.removed");
    if (typeof value === "string") {
      if (path.endsWith(".assignee_id")) return people.name(value || null);
      if (path.endsWith(".assignee_type")) {
        const kinds: Record<string, string> = {
          member: "mentionMember",
          agent: "mentionAgent",
          squad: "mentionSquad",
        };
        return kinds[value] ? text(kinds[value]) : text("unassigned");
      }
      return value || "—";
    }
    const node = blueprintNodeSchema.safeParse(value);
    if (node.success)
      return [
        node.data.title,
        node.data.requirements,
        people.name(node.data.assignee_id || null),
        node.data.due_date,
      ]
        .filter(Boolean)
        .join("\n");
    const edge = blueprintEdgeSchema.safeParse(value);
    if (edge.success) {
      const nodes = [
        ...(conflict?.local.nodes || []),
        ...(conflict?.remote.graph.nodes || []),
      ];
      const title = (id: string) =>
        nodes.find((n) => n.id === id)?.title || "?";
      return `${title(edge.data.from)} → ${title(edge.data.to)}\n${edge.data.handoff}`;
    }
    return "—";
  }
  function change(next: BlueprintGraph) {
    if (!editable) return;
    const before = graphRef.current;
    if (graphEqual(before, next)) return;
    graphRef.current = next;
    setHistory((h) => [...h.slice(-49), { before, after: next }]);
    setRedo([]);
    setGraph(next);
    setError(null);
  }
  function selectNode(id: string) {
    setMultiSelected([]);
    setEdgeID("");
    setSelected(id);
  }
  function selectNewNode(n: BlueprintNode) {
    selectNode(n.id);
    if (!canvas.current) return;
    const left = pan.x + n.position.x * zoom;
    const top = pan.y + n.position.y * zoom;
    if (left < 0 || top < 0 || left + blueprintCard.width * zoom > canvas.current.clientWidth || top + blueprintCard.height * zoom > canvas.current.clientHeight) {
      setPan({x:40 - n.position.x * zoom, y:40 - n.position.y * zoom});
    }
  }
  function selectEdge(id: string) {
    setMultiSelected([]);
    setSelected("");
    setEdgeID(id);
  }
  function patchNode(patch: Partial<BlueprintNode>) {
    const latest = graphRef.current;
    change({
      ...latest,
      nodes: latest.nodes.map((n) =>
        n.id === selected ? { ...n, ...patch } : n,
      ),
    });
  }
  function undoChange(back: boolean) {
    const list = back ? history : redo,
      step = list.at(-1);
    if (!step) return;
    const merged = mergeGraphs(
      back ? step.after : step.before,
      back ? step.before : step.after,
      graphRef.current,
    );
    graphRef.current = merged.graph;
    setGraph(merged.graph);
    if (back) {
      setHistory((h) => h.slice(0, -1));
      setRedo((h) => [...h, step]);
    } else {
      setRedo((h) => h.slice(0, -1));
      setHistory((h) => [...h, step]);
    }
    if (merged.conflicts.length)
      setError(new Error(text("project.undoConflict")));
  }
  function addEdge(from: string, to: string) {
    if (!editable) return;
    if (!validEdge(graph, from, to)) {
      setError(new Error(text("project.invalidEdge")));
      return;
    }
    change({
      ...graph,
      edges: [
        ...graph.edges,
        { id: crypto.randomUUID(), from, to, handoff: "" },
      ],
    });
    setConnectFrom("");
  }
  function fit() {
    if (!canvas.current || !displayed.nodes.length) return;
    const {clientWidth: width, clientHeight: height} = canvas.current;
    const xs = displayed.nodes.map(n => n.position.x);
    const ys = displayed.nodes.map(n => n.position.y);
    const left = Math.min(...xs), top = Math.min(...ys);
    const graphWidth = Math.max(...xs) - left + blueprintCard.width;
    const graphHeight = Math.max(...ys) - top + blueprintCard.height;
    const scale = Math.min(1.2, Math.max(0.15, Math.min((width - 56) / graphWidth, (height - 56) / graphHeight)));
    setZoom(scale);
    setPan({
      x: Math.max(28, (width - graphWidth * scale) / 2) - left * scale,
      y: Math.max(28, (height - graphHeight * scale) / 2) - top * scale,
    });
  }
  const hasNodes = displayed.nodes.length > 0;
  const inspectorVisible = !!node || !!edge || editable;
  useEffect(()=>{
    if(!hasNodes || focusIssue) return;
    const frame=requestAnimationFrame(fit);
    return ()=>cancelAnimationFrame(frame);
  },[hasNodes,previewGraph,viewVersion,fullscreen,sidechat,focusIssue,inspectorVisible]);
  const action = useTeamAction(async (mode: string | {prompt:string}) => {
    if (mode === "rebase") {
      const base = baseRef.current;
      if (!base) return;
      const response = await teamApi.getBlueprintDraft(project.id, true);
      const remote = response.draft;
      if (!remote) return;
      const merged = mergeGraphs(base.graph, graphRef.current, remote.graph);
      if (merged.conflicts.length)
        setConflict({
          base: base.graph,
          local: graphRef.current,
          remote,
          conflicts: merged.conflicts,
        });
      else {
        baseRef.current = remote;
        setDraft(remote);
        setGraph(merged.graph);
      }
      setRemotePublished(null);
    }
    if (typeof mode === "object") {
      if (!canPublish || viewVersion || project.workflow_id) return;
      const saved = editable ? await save() : (await teamApi.getBlueprintDraft(project.id, true)).draft;
      if (!saved || (editable && !graphEqual(graphRef.current, saved.graph))) return;
      if (!editable) synced(saved);
      const options={agent_id:"work",expected_revision:saved.revision,request_id:crypto.randomUUID(),
        instructions:mode.prompt,selected_nodes:[],topic_id:"",scope:"all",private:true};
      const input:{input_hash:string}=await teamApi.previewProjectPlanning(project.id,options);
      const {id}=await teamApi.requestProjectPlanning(project.id,{...options,input_hash:input.input_hash});
      setProposal({id,revision:saved.revision,prompt:mode.prompt});
      return;
    }
    if(mode==="adopt" && proposal && generated.data && previewGraph && !viewVersion && !dirty && canPublish){
      await teamApi.applyProjectSuggestion(project.id,proposal.id,generated.data.changes,proposal.revision);
      setProposal(undefined);
      const {draft:updated}=await teamApi.getBlueprintDraft(project.id);
      if(updated){setHistory(h=>[...h,{before:graphRef.current,after:updated.graph}]);setRedo([]);synced(updated);}
      return;
    }
    if (mode === "refresh") {
      if (!window.confirm(text("project.refreshConfirm"))) return;
      await save(true);
    }
    if (mode === "edit") {
      const response = await teamApi.getBlueprintDraft(project.id, true);
      if (response.draft) synced(response.draft);
    }
    if (mode === "preview") {
      const saved = await save();
      if (!saved || !graphEqual(graphRef.current, saved.graph)) return;
      const body = {
        expected_revision: saved.revision,
        base_version: saved.base_version,
        request_id: crypto.randomUUID(),
        reason,
      };
      setPublishBody(body);
      setPreview(await teamApi.previewBlueprint(project.id, body));
    }
    if (mode === "publish" && publishBody) {
      const v = await teamApi.publishBlueprint(project.id, {
        ...publishBody,
        reason,
      });
      setPreview(null);
      baseRef.current = null;
      setDraft(null);
      setGraph(v.graph);
      setHistory([]);
      setRedo([]);
    }
  });
  const existing = useTeamQuery(
    ["issues", "blueprint-candidates", project.id],
    () => allProjectIssues(project.id, {includeUnassigned:true}),
    adding,
  );
  const includedIds = new Set(graph.nodes.map(n => n.issue_id));
  const term = search.trim().toLowerCase();
  const candidates = (existing.data || []).filter(i => !includedIds.has(i.id) &&
    `${i.title} ${i.identifier}`.toLowerCase().includes(term));
  const include = useTeamAction(async (i: Issue) => {
    const topics = await teamApi.listIssueProjectTopics(i.id);
    const currentGraph = graphRef.current;
    const alreadyIncluded = currentGraph.nodes.find(n => n.issue_id === i.id);
    if (alreadyIncluded) {
      selectNewNode(alreadyIncluded);
      return;
    }
    const adopted = topics.topics.flatMap(t => t.adopted_versions.map(v => v.content));
    const contract = {
      title:i.title, requirements:importProjectRequirements(i.description || "", adopted),
      assignee_type:i.assignee_type || "", assignee_id:i.assignee_id || "",
      due_date:i.due_date?.slice(0,10) || "",
    };
    const n = {
      ...newNode(i.title), ...contract, issue_id:i.id,
      baseline:{...contract, description:i.description || "", status:i.status, project_id:i.project_id || ""},
      position:{
        x:80 + (currentGraph.nodes.length % 4) * 300,
        y:80 + Math.floor(currentGraph.nodes.length / 4) * 170,
      },
    };
    change({...currentGraph, nodes:[...currentGraph.nodes, n]});
    selectNewNode(n);
  });
  return (
    <section className="mw-blueprint" data-fullscreen={fullscreen||undefined} data-sidechat={sidechat || undefined}>
      <div className="project-plan-heading">
        <div>
          <span className="project-eyebrow">{text("project.blueprint")}</span>
          <h2>
            {previewGraph ? "施工蓝图 · 未发布调整" : viewVersion
              ? `V${viewVersion.number}`
              : !current
                ? text("project.planDraft")
                : unpublished
                  ? `${text("project.unpublished")} · ${text("project.basedOn")} V${current.number}`
                  : `${text("project.currentPlan")} V${current.number} · ${text("project.effective")}`}
          </h2>
          <span className="project-save-state" role="status">
            {saving
              ? text("project.saving")
              : error
                ? text("project.saveFailed")
                : conflict
                  ? text("project.conflict")
                  : dirty
                    ? text("project.unsaved")
                    : text("project.saved")}
            {displayedAuthor && ` · ${people.name(displayedAuthor)}`}
          </span>
        </div>
        <div className="project-actions">
          <Action primary={fullscreen} onClick={()=>setFullscreen(value=>!value)}><Maximize size={15}/>{fullscreen ? "退出全屏" : "全屏放大画布"}</Action>
          {!viewVersion && (
            <Action onClick={() => setStarting(true)}>
              <Play size={15} />
              {text("project.startTasks")}
            </Action>
          )}
          {viewVersion ? (
            <Action onClick={() => setViewVersion(null)}>
              {text("project.backCurrent")}
            </Action>
          ) : editable ? (
            <>
              {!dirty && !saving && !error ? (
                <span className="project-save-confirm" role="status">
                  <Check size={15} />
                  {text("project.saved")}
                </span>
              ) : (
                <Action
                  disabled={saving || !!conflict}
                  onClick={() => void save()}
                >
                  <Save size={15} />
                  {text(
                    saving
                      ? "project.saving"
                      : error
                        ? "retry"
                        : "project.save",
                  )}
                </Action>
              )}
              {canPublish && (
                <Action
                  primary
                  disabled={saving || !!conflict || action.isPending}
                  onClick={(e) => {
                    reviewTrigger.current = e.currentTarget;
                    action.mutate("preview");
                  }}
                >
                  {text("project.reviewPublish")}
                </Action>
              )}
            </>
          ) : canPublish && !project.workflow_id && !proposal ? (
            <Action primary onClick={() => action.mutate("edit")}>
              {text("project.editDraft")}
            </Action>
          ) : null}
        </div>
      </div>
      {proposal && <div className="project-notice" role="status">
        {generated.error ? generated.error.message : draft?.revision!==proposal.revision || conflict || remotePublished ? "草案已更新，请重新比较建议" : previewGraph ? `已生成蓝图草稿 · ${previewGraph.nodes.length} 个阶段节点（仅你可见，未发布）` : "团队助手正在拆解施工蓝图…"}
        {previewGraph && <Action primary disabled={dirty || saving || !!viewVersion || action.isPending} onClick={()=>action.mutate("adopt")}>采用到未发布草案</Action>}
        <Action disabled={action.isPending} onClick={()=>{setPlanning({prompt:proposal.prompt});setProposal(undefined)}}>逐项比较</Action>
        <Action disabled={action.isPending} onClick={()=>setProposal(undefined)}>关闭预览</Action>
      </div>}
      <PlanFailure
        error={error || action.error || draftQuery.error || versionsQuery.error}
      />
      {!viewVersion && current && <BlueprintCancellations projectId={project.id} focusIssue={focusIssue}/>}
      {project.workflow_id && <Empty>{text("project.customWorkflow")}</Empty>}
      {remotePublished && (
        <div className="project-notice">
          {text(
            remotePublished.updated_by === user.id
              ? "project.selfPublished"
              : "project.remotePublished",
          )}
          <Action onClick={() => action.mutate("rebase")}>
            {text("project.rebaseLocal")}
          </Action>
        </div>
      )}
      <div className="project-canvas-tools">
        {editable && (
          <>
            <Action
              onClick={() => {
                const n = newNode(text("project.untitled"));
                n.position = {
                  x: 80 + (graph.nodes.length % 4) * 300,
                  y: 80 + Math.floor(graph.nodes.length / 4) * 170,
                };
                change({ ...graph, nodes: [...graph.nodes, n] });
                selectNewNode(n);
              }}
            >
              <Plus size={15} />
              {text("project.addNode")}
            </Action>
            <Action onClick={() => setAdding(true)}>
              {text("project.includeExisting")}
            </Action>
            <Action
              aria-label={text("project.undo")}
              disabled={!history.length}
              onClick={() => undoChange(true)}
            >
              <Undo2 size={16} />
            </Action>
            <Action
              aria-label={text("project.redo")}
              disabled={!redo.length}
              onClick={() => undoChange(false)}
            >
              <Redo2 size={16} />
            </Action>
            <Action onClick={() => change(layoutGraph(graph))}>
              <LayoutGrid size={15} />
              {text("project.layout")}
            </Action>
          </>
        )}
        {editable && (
          <Action
            disabled={saving || !!conflict}
            onClick={() => action.mutate("refresh")}
          >
            {text("project.refreshContracts")}
          </Action>
        )}
        {!viewVersion && !project.workflow_id && (
          <Action
            onClick={() => setSidechat(open=>!open)} aria-expanded={sidechat}
            disabled={saving || !!conflict}
          >
            <Sparkles size={15} />
            团队助手拆解蓝图
          </Action>
        )}
        <Action
          aria-pressed={boxSelect}
          primary={boxSelect}
          onClick={() => setBoxSelect((v) => !v)}
        >
          <Maximize size={15} />
          {text("project.boxSelect")}
        </Action>
        <Picker
          label={text("project.findNode")}
          value={selected}
          options={displayed.nodes.map((n) => ({
            value: n.id,
            label: n.title,
          }))}
          onChange={(id) => {
            const n = displayed.nodes.find((n) => n.id === id);
            if (!n) return;
            selectNode(id);
            setZoom(0.9);
            setPan({ x: 40 - n.position.x * 0.9, y: 40 - n.position.y * 0.9 });
          }}
        />
        <span className="team-spacer" />
        <Action
          aria-label={text("project.zoomOut")}
          onClick={() => setZoom((z) => Math.max(0.15, z - 0.15))}
        >
          <ZoomOut size={16} />
        </Action>
        <span>{Math.round(zoom * 100)}%</span>
        <Action
          aria-label={text("project.zoomIn")}
          onClick={() => setZoom((z) => Math.min(2, z + 0.15))}
        >
          <ZoomIn size={16} />
        </Action>
        <Action
          aria-label={text("project.fit")}
          title={text("project.fit")}
          onClick={fit}
        >
          <Maximize size={16} />
          {text("project.fit")}
        </Action>
        <Action onClick={() => setShowHistory(true)}>
          <History size={15} />
          {text("project.history")}
        </Action>
      </div>
      {viewVersion && (
        <p className="project-helper">{text("project.historicalStatus")}</p>
      )}
      {connectFrom && (
        <div className="project-notice">
          {text("project.connectHint")}{" "}
          <Action onClick={() => setConnectFrom("")}>{text("cancel")}</Action>
        </div>
      )}
      {(boxSelect || multiSelected.length > 0) && <p className="project-helper">
        {text("project.multiSelectHint")}
        {multiSelected.length > 0 && ` · ${multiSelected.length}`}
      </p>}
      <div className="project-editor-body">
        <div
          ref={canvas}
          className="project-canvas"
          tabIndex={0}
          aria-label={text("project.blueprint")}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            const key = e.key.toLowerCase();
            if (editable && !e.altKey && ((e.metaKey || e.ctrlKey) && key === "z" || e.ctrlKey && key === "y")) {
              e.preventDefault();
              undoChange(key === "z" && !e.shiftKey);
            }
          }}
          onPointerCancel={e => cancelGesture(e.pointerId)}
          onLostPointerCapture={e => cancelGesture(e.pointerId)}
          onPointerDown={(e) => {
            if (e.button !== 0 || gesture.current || e.target !== e.currentTarget) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const start = { x:e.clientX, y:e.clientY };
            if (e.shiftKey || boxSelect) {
              gesture.current = { kind:"box", pointerId:e.pointerId, start };
              const rect = e.currentTarget.getBoundingClientRect();
              const x = start.x - rect.left, y = start.y - rect.top;
              setSelectionBox({ x, y, endX:x, endY:y });
            } else {
              gesture.current = { kind:"pan", pointerId:e.pointerId, start, pan };
            }
          }}
          onPointerMove={(e) => {
            const active = gesture.current;
            if (!active || active.pointerId !== e.pointerId) return;
            if (active.kind === "node") {
              setNodePreview({ id:active.id, position:draggedPosition(active,e.clientX,e.clientY) });
            } else if (active.kind === "pan") {
              setPan({
                x:active.pan.x + e.clientX - active.start.x,
                y:active.pan.y + e.clientY - active.start.y,
              });
            } else {
              const rect = e.currentTarget.getBoundingClientRect();
              setSelectionBox({
                x:active.start.x - rect.left, y:active.start.y - rect.top,
                endX:e.clientX - rect.left, endY:e.clientY - rect.top,
              });
            }
          }}
          onPointerUp={(e) => {
            const active = gesture.current;
            if (!active || active.pointerId !== e.pointerId) return;
            gesture.current = null;
            if (active.kind === "node") {
              setNodePreview(null);
              const position = draggedPosition(active,e.clientX,e.clientY);
              if (position.x === active.position.x && position.y === active.position.y) return;
              const latest = graphRef.current;
              if (latest.nodes.some(n => n.id === active.id)) {
                change({...latest, nodes:latest.nodes.map(n => n.id === active.id ? {...n,position} : n)});
              }
            } else if (active.kind === "pan") {
              if (active.start.x === e.clientX && active.start.y === e.clientY) {
                selectNode("");
              }
            } else {
              const rect = e.currentTarget.getBoundingClientRect();
              const box = {
                x:active.start.x - rect.left, y:active.start.y - rect.top,
                endX:e.clientX - rect.left, endY:e.clientY - rect.top,
              };
              const ids = displayed.nodes
                .filter((n) => {
                  const x = n.position.x * zoom + pan.x,
                    y = n.position.y * zoom + pan.y;
                  return (
                    x + blueprintCard.width * zoom >= Math.min(box.x, box.endX) &&
                    x <= Math.max(box.x, box.endX) &&
                    y + blueprintCard.height * zoom >= Math.min(box.y, box.endY) &&
                    y <= Math.max(box.y, box.endY)
                  );
                })
                .map((n) => n.id);
              setMultiSelected(ids);
              setSelected(ids[0] || "");
              setEdgeID("");
              setSelectionBox(null);
              setBoxSelect(false);
            }
          }}
        >
          {selectionBox && (
            <div
              className="project-selection-box"
              style={{
                left: Math.min(selectionBox.x, selectionBox.endX),
                top: Math.min(selectionBox.y, selectionBox.endY),
                width: Math.abs(selectionBox.endX - selectionBox.x),
                height: Math.abs(selectionBox.endY - selectionBox.y),
              }}
            />
          )}
          {!displayed.nodes.length && (
            <div className="project-canvas-empty">
              <GitBranch size={40} />
              <h3>{text("project.emptyCanvas")}</h3>
              <p>{text("project.emptyCanvasHint")}</p>
            </div>
          )}
          <div
            className="project-canvas-world"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
          >
            <svg className="project-edges" width="12000" height="12000">
              <defs>
                {["normal", "selected", "locked"].map(tone => (
                  <marker key={tone} id={`${arrowId}-${tone}`} className={`project-arrow-${tone}`}
                    viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M 0 0 L 10 5 L 0 10 z" />
                  </marker>
                ))}
              </defs>
              {displayed.edges.map((e) => {
                const a = nodesById.get(e.from), b = nodesById.get(e.to);
                if (!a || !b) return null;
                const sourceIssue = issuesById.get(a.issue_id);
                const reason = startById.get(b.issue_id)?.reason;
                const missing = e.requires_delivery && reason === `等待前置（缺件）：${sourceIssue?.title || a.title}`;
                const label = missing ? "缺交付物 · 锁定" : e.requires_delivery ? "需交付文件" : "完成后推进";
                const x = a.position.x + blueprintCard.width, bx = b.position.x;
                const y = a.position.y + blueprintCard.height / 2, by = b.position.y + blueprintCard.height / 2;
                const bend = Math.max(28, Math.min(100, Math.abs(bx - x) * 0.55));
                const path = `M${x},${y} C${x + bend},${y} ${bx - bend},${by} ${bx},${by}`;
                const textWidth = missing ? 96 : 74;
                const compact = bx - x < textWidth + 6 && Math.abs(by - y) < blueprintCard.height + 25;
                const width = compact ? 20 : textWidth;
                const tone = missing ? "locked" : edgeID === e.id ? "selected" : "normal";
                return (
                  <g
                    key={e.id}
                    className={edgeID === e.id ? "selected" : ""}
                    data-locked={missing || undefined}
                    role="button"
                    tabIndex={0}
                    aria-label={`${a.title} → ${b.title}`}
                    onKeyDown={event => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      selectEdge(e.id);
                    }}
                    onClick={() => selectEdge(e.id)}
                  >
                    <title>{label}{e.handoff && ` · ${e.handoff}`}</title>
                    <path className="edge-hit" d={path}/>
                    <path className="edge-line" markerEnd={`url(#${arrowId}-${tone})`} d={path}/>
                    <g className="project-edge-badge" data-delivery={e.requires_delivery || undefined}
                      transform={`translate(${(x + bx) / 2},${(y + by) / 2})`}>
                      <rect x={-width / 2} y="-11" width={width} height="22" rx="11"/>
                      <text textAnchor="middle" y="4">{compact ? (missing ? "!" : e.requires_delivery ? "件" : "→") : label}</text>
                    </g>
                  </g>
                );
              })}
            </svg>
            {displayed.nodes.map((n) => {
              const issue = issuesById.get(n.issue_id);
              const owner = issue && readTaskOwnerId(issue, "");
              const output = n.requirements.match(/(?:^|[\n|｜])\s*(?:产出|输出|交付物)\s*[:：]\s*([^\n|｜]+)/u)?.[1]?.trim();
              const deliverable = output ? `产出：${output}` : n.requirements.trim();
              const ExecutorIcon = n.assignee_type === "agent" ? Bot : UserRound;
              const reason = startById.get(n.issue_id)?.reason;
              return (
                <article
                  key={n.id}
                  className={`project-node ${selected === n.id || multiSelected.includes(n.id) ? "selected" : ""} ${n.issue_id ? "" : "new"}`}
                  data-editable={editable || undefined}
                  style={{ left: n.position.x, top: n.position.y, width: blueprintCard.width, height: blueprintCard.height }}
                  tabIndex={0}
                  onClick={(event) => {
                    if (event.shiftKey) {
                      const ids = multiSelected.length ? multiSelected : selected ? [selected] : [];
                      const next = ids.includes(n.id) ? ids.filter(id => id !== n.id) : [...ids,n.id];
                      setMultiSelected(next);
                      setSelected(next.at(-1) || "");
                      setEdgeID("");
                      return;
                    }
                    if (connectFrom) addEdge(connectFrom, n.id);
                    else selectNode(n.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget || e.key !== "Enter") return;
                    e.preventDefault();
                    if (connectFrom) addEdge(connectFrom, n.id);
                    else selectNode(n.id);
                  }}
                  onPointerDown={(e) => {
                    if (
                      !editable || e.button !== 0 || gesture.current ||
                      e.shiftKey || connectFrom ||
                      (e.target instanceof Element && e.target.closest("button"))
                    )
                      return;
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    gesture.current = {
                      kind:"node", pointerId:e.pointerId, id:n.id,
                      start:{x:e.clientX,y:e.clientY}, position:n.position, scale:zoom,
                    };
                  }}
                >
                  <div className="project-node-meta">
                    <span>
                      {issue?.identifier ||
                        text(
                          n.issue_id ? "project.existing" : "project.proposed",
                        )}
                    </span>
                    {issue && <Status value={issue.status} label={issue.status === "blocked" ? "阻塞" : undefined} />}
                  </div>
                  <strong title={n.title}>{n.title}</strong>
                  {deliverable && <div className="project-node-output" title={deliverable}><FileCheck size={13}/><span>{deliverable}</span></div>}
                  <div className="project-node-people">
                    <span data-agent={n.assignee_type === "agent" || undefined} title={n.assignee_id ? people.name(n.assignee_id) : undefined}>
                      <ExecutorIcon size={13}/>执行：{n.assignee_id ? people.name(n.assignee_id) : "未安排"}
                    </span>
                    {owner && <span title={people.name(owner)}>负责：{people.name(owner)}</span>}
                  </div>
                  <div className="project-node-footer">
                    <span>截止 {n.due_date || "未设定"}</span>
                    {reason === "前置已变更待复核" && <span className="project-node-alert"><CircleAlert size={12}/>待复核</span>}
                  </div>
                  {editable && (
                    <button
                      className="project-link-handle"
                      title={text("project.connect")}
                      aria-label={text("project.connect")}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConnectFrom(n.id);
                      }}
                    >
                      <Link2 size={14} />
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        </div>
        <aside className="project-inspector" hidden={!inspectorVisible}>
          {node ? (
            <>
              <div className="project-inspector-title">
                <h3>{text("project.taskDetails")}</h3>
                <div className="project-actions">{node.issue_id && (!viewVersion || issues.some(issue => issue.id === node.issue_id)) && (
                  <Action onClick={() => onOpen(node.issue_id)}>
                    打开任务
                  </Action>
                )}
                <Action onClick={()=>selectNode("")}>收起</Action></div>
              </div>
              {selectedReason && /前置|复核/u.test(selectedReason) && (
                <div className="project-inspector-state" data-tone="warning"><CircleAlert size={15}/>{selectedReason}</div>
              )}
              {latestDelivery && !viewVersion && !previewGraph && <div className="project-inspector-state"
                data-tone={latestDelivery.decision === "approved" || latestDelivery.decision === "completed" ? "success" : undefined}>
                <FileCheck size={15}/><div><strong>{deliveryLabel} · V{latestDelivery.version}</strong>
                  {latestDelivery.attachments.length > 0 && <small>{latestDelivery.attachments.map(file => file.name).join("、")}</small>}
                </div>
              </div>}
              {!node.issue_id && (
                <p className="project-notice">
                  {text("project.generatedOnPublish")}
                </p>
              )}
              <Field label={text("project.title")}>
                <Input
                  disabled={!editable}
                  value={node.title}
                  onChange={(e) => patchNode({ title: e.target.value })}
                />
              </Field>
              <Field label={text("project.requirements")}>
                <Textarea
                  rows={6}
                  disabled={!editable}
                  value={node.requirements}
                  onChange={(e) => patchNode({ requirements: e.target.value })}
                />
              </Field>
              {node.baseline?.description && (
                <details>
                  <summary>{text("project.originalInput")}</summary>
                  <p className="project-original">
                    {displayProjectRequirements(node.baseline.description)}
                  </p>
                </details>
              )}
              <div className="project-inspector-people">
                {selectedOwner && <Field label="负责人">
                  <Input readOnly value={people.name(selectedOwner)}/>
                </Field>}
                <Field label="执行者">
                  <SearchPicker
                    disabled={!editable}
                    label="执行者"
                    searchLabel="搜索执行者"
                    value={
                      node.assignee_id
                        ? `${node.assignee_type}:${node.assignee_id}`
                        : "none"
                    }
                    options={people.assigneeOptions}
                    onChange={(v) => {
                      const [type, id] = v === "none" ? ["", ""] : v.split(":");
                      patchNode({
                        assignee_type: id ? type : "",
                        assignee_id: id || "",
                      });
                    }}
                  />
                </Field>
                {editable && <p className="project-helper">{text("project.noDispatchHint")}</p>}
              </div>
              <Field label={text("project.dueDate")}>
                <Input
                  type="date"
                  disabled={!editable}
                  value={node.due_date}
                  onChange={(e) => patchNode({ due_date: e.target.value })}
                />
              </Field>
              <h4>{text("project.predecessors")}</h4>
              {displayed.edges
                .filter((e) => e.to === node.id)
                .map((e) => (
                  <button
                    key={e.id}
                    className="project-predecessor"
                    onClick={() => selectEdge(e.id)}
                  >
                    {displayed.nodes.find((n) => n.id === e.from)?.title} →{" "}
                    {node.title}
                  </button>
                ))}
              {editable && (
                <Picker
                  label={text("project.addPredecessor")}
                  value=""
                  options={graph.nodes
                    .filter((n) => validEdge(graph, n.id, node.id))
                    .map((n) => ({ value: n.id, label: n.title }))}
                  onChange={(v) => addEdge(v, node.id)}
                />
              )}
              {editable && (
                <Action
                  onClick={() => {
                    if (!window.confirm(text("project.removeConfirm"))) return;
                    change({
                      ...graph,
                      nodes: graph.nodes.filter((n) => n.id !== node.id),
                      edges: graph.edges.filter(
                        (e) => e.from !== node.id && e.to !== node.id,
                      ),
                    });
                    selectNode("");
                  }}
                >
                  <Trash2 size={15} />
                  {text("project.removeNode")}
                </Action>
              )}
            </>
          ) : edge ? (
            <>
              <h3>{text("project.dependency")}</h3>
              <p>
                {displayed.nodes.find((n) => n.id === edge.from)?.title} →{" "}
                {displayed.nodes.find((n) => n.id === edge.to)?.title}
              </p>
              <Field label="放行条件">
                <Picker
                  label="放行条件"
                  disabled={!editable}
                  value={edge.requires_delivery ? "file" : "done"}
                  options={[{value:"done",label:"完成即可"},{value:"file",label:"完成并提交交付文件"}]}
                  onChange={value => {
                    const latest = graphRef.current;
                    change({...latest, edges:latest.edges.map(current =>
                      current.id === edge.id ? {...current, requires_delivery:value === "file" || undefined} : current)});
                  }}
                />
              </Field>
              <Field label={text("project.handoff")}>
                <Textarea
                  disabled={!editable}
                  value={edge.handoff}
                  onChange={(e) =>
                    change({
                      ...graph,
                      edges: graph.edges.map((v) =>
                        v.id === edge.id
                          ? { ...v, handoff: e.target.value }
                          : v,
                      ),
                    })
                  }
                />
              </Field>
              {editable && (
                <Action
                  onClick={() => {
                    change({
                      ...graph,
                      edges: graph.edges.filter((e) => e.id !== edge.id),
                    });
                    setEdgeID("");
                  }}
                >
                  <Trash2 size={15} />
                  {text("project.removeEdge")}
                </Action>
              )}
            </>
          ) : (
            <div className="project-inspector-empty">
              <GitBranch size={28} />
              <h3>{text("project.selectNode")}</h3>
              <p>{text("project.directionHint")}</p>
            </div>
          )}
        </aside>
      </div>
      {sidechat && (
        <SidePanel
          key={"blueprint:"+project.id}
          ws={workspace.id}
          kind="blueprint"
          id={project.id}
          context={{ title: project.title, pills:[`项目：${project.title}`,`蓝图节点 ${visiblePlan.nodes.length} 个`,"已加载依赖与门槛"] }}
          close={() => setSidechat(false)}
          blueprintStatus={proposal && (generated.error?.message || (previewGraph ? `已生成蓝图草稿 · ${previewGraph.nodes.length} 个阶段节点` : "正在生成蓝图草稿…"))}
          onDraftBlueprint={canPublish && !project.workflow_id && !viewVersion && !proposal && !saving && !conflict && !action.isPending ? prompt => action.mutate({prompt}) : undefined}
        />
      )}
      {planning && draft && (
        <ProjectPlanning
          project={project}
          draft={draft}
          sidecarPrompt={planning.prompt}
          selectedNodes={
            multiSelected.length ? multiSelected : selected ? [selected] : []
          }
          onClose={() => setPlanning(undefined)}
          onApplied={async () => {
            const response = await teamApi.getBlueprintDraft(project.id);
            if (response.draft) {
              setHistory((h) => [
                ...h,
                { before: graphRef.current, after: response.draft!.graph },
              ]);
              setRedo([]);
              synced(response.draft);
            }
          }}
        />
      )}
      {starting && (
        <ProjectStart
          project={project}
          localUnpublished={unpublished}
          onClose={() => setStarting(false)}
          onViewChanges={() => setStarting(false)}
        />
      )}
      {adding && (
        <Modal
          className="mw-blueprint-dialog mw-blueprint-candidates"
          title={text("project.includeExisting")}
          onClose={() => {
            if (!include.isPending) setAdding(false);
          }}
        >
          <div className="mw-blueprint-dialog-body">
            <Input
              autoFocus
              aria-label={text("search")}
              placeholder={text("search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Failure error={existing.error || include.error} />
            <div className="project-candidate-list">
              {candidates.map((i) => (
                <button
                  key={i.id}
                  disabled={include.isPending}
                  onClick={() => include.mutate(i)}
                >
                  <span>
                    <strong>{i.title}</strong>
                    <small>
                      {i.identifier} ·{" "}
                      {i.project_id ? project.title : text("project.noProject")}
                    </small>
                  </span>
                  <Plus size={17} />
                </button>
              ))}
              {existing.isPending && <Empty>{text("loading")}</Empty>}
              {existing.isSuccess && !candidates.length && <Empty>{text("project.noCandidates")}</Empty>}
            </div>
          </div>
        </Modal>
      )}
      {preview && (
        <Modal
          wide
          initialFocus={() => publishReason.current}
          finalFocus={() => reviewTrigger.current}
          className="mw-blueprint-dialog mw-blueprint-preview"
          title={`${text("project.reviewPublish")} V${preview.version}`}
          onClose={() => { if (!action.isPending) setPreview(null); }}
        >
          <div className="mw-blueprint-dialog-body">
            <p>{text("project.publishHint")}</p>
            {preview.automatic_agent_count !== undefined && <p>发布后将自动请求 {preview.automatic_agent_count} 项已就绪的智能体或小队任务开始执行。</p>}
            <div className="project-change-list">
              {preview.changes.map((c, i) => (
                <div key={`${c.node_id}-${i}`}>
                  <span className={`project-change-${c.kind}`}>
                    {text(`project.change.${c.kind}`)}
                  </span>
                  <strong>{c.title}</strong>
                  <ProjectChangeDetails
                    before={current?.graph || emptyGraph()}
                    after={preview.graph}
                    id={c.node_id}
                    name={people.name}
                  />
                </div>
              ))}
            </div>
            <Field label={text("project.publishReason")}>
              <Textarea
                ref={publishReason}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            <PlanFailure error={action.error} />
            <Action
              primary
              disabled={action.isPending}
              onClick={() => action.mutate("publish")}
            >
              {text("project.publish")} V{preview.version}
            </Action>
          </div>
        </Modal>
      )}
      {showHistory && (
        <Modal
          wide
          className="mw-blueprint-dialog mw-blueprint-history"
          title={text("project.history")}
          onClose={() => setShowHistory(false)}
        >
          <div className="mw-blueprint-dialog-body">
            {versions.map((v, i) => (
              <article className="project-version" key={v.id}>
                <div>
                  <h3>
                    V{v.number} · {v.reason || text("project.planPublished")}
                  </h3>
                  <small>
                    {people.name(v.published_by)} ·{" "}
                    {new Date(v.created_at).toLocaleString()}
                  </small>
                </div>
                <Action
                  onClick={() => {
                    setConnectFrom("");
                    selectNode("");
                    setViewVersion(v);
                    setShowHistory(false);
                  }}
                >
                  {text("project.viewVersion")}
                </Action>
                <ul>
                  {describeChanges(
                    versions[i + 1]?.graph || emptyGraph(),
                    v.graph,
                  ).map((c, j) => (
                    <li key={j}>
                      {text(`project.change.${c.kind}`)} ·{" "}
                      {c.title || text("project.dependency")}
                      <ProjectChangeDetails
                        before={versions[i + 1]?.graph || emptyGraph()}
                        after={v.graph}
                        id={c.id}
                        name={people.name}
                      />
                    </li>
                  ))}
                </ul>
              </article>
            ))}
            {!versions.length && <Empty>{text("project.noVersions")}</Empty>}
          </div>
        </Modal>
      )}
      {conflict && (
        <Modal wide title={text("project.conflict")} onClose={() => {}}>
          <p>{text("project.conflictHint")}</p>
          {conflict.conflicts.map((c) => (
            <div className="project-conflict" key={c.path}>
              <strong>{conflictLabel(c.path)}</strong>
              <label>
                <input
                  type="radio"
                  name={c.path}
                  checked={choices[c.path] === "local"}
                  onChange={() => setChoices({ ...choices, [c.path]: "local" })}
                />
                {text("project.keepLocal")}
                <pre>{conflictValue(c.path, c.local)}</pre>
              </label>
              <label>
                <input
                  type="radio"
                  name={c.path}
                  checked={choices[c.path] === "remote"}
                  onChange={() =>
                    setChoices({ ...choices, [c.path]: "remote" })
                  }
                />
                {text("project.keepRemote")}
                <pre>{conflictValue(c.path, c.remote)}</pre>
              </label>
            </div>
          ))}
          <Action
            primary
            disabled={conflict.conflicts.some((c) => !choices[c.path])}
            onClick={() => {
              const merged = mergeGraphs(
                conflict.base,
                conflict.local,
                conflict.remote.graph,
                choices,
              );
              baseRef.current = conflict.remote;
              setDraft(conflict.remote);
              setGraph(merged.graph);
              setConflict(null);
              setChoices({});
              setError(null);
            }}
          >
            {text("project.applyMerge")}
          </Action>
        </Modal>
      )}
    </section>
  );
}
