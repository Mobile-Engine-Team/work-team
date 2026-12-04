import { useCallback, useEffect, useMemo, useState, type DragEvent } from "react";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type OnSelectionChangeParams,
} from "@xyflow/react";
import { Maximize2, Minimize2 } from "lucide-react";
import { Action, Empty, Failure } from "../ui";
import {
  TRIGGER_CATEGORIES,
  TRIGGER_OPTIONS,
  createAutomation,
  emptyGraph,
  getAutomation,
  isScheduleEvent,
  updateAutomation,
  type RelayGraph,
  type RelayNode,
} from "./api";
import { ActionNodeEditor, TriggerNodeEditor, WaitNodeEditor } from "./nodes";
import { flowNodeTypes, type FlowNodeData } from "./flow-nodes";

type AgentOption = { id: string; name: string };
type MemberOption = { user_id: string; name: string };

type PalettePayload =
  | { kind: "action"; type: "run" | "notify" }
  | { kind: "trigger"; event: string };

function defaultTriggerConfig(event: string): Record<string, unknown> {
  const base: Record<string, unknown> = { event, room_id: "", issue_id: "" };
  if (isScheduleEvent(event)) {
    base.timezone = "Asia/Shanghai";
    if (event === "schedule.at") base.at = "";
    if (event === "schedule.every") base.every_seconds = 300;
    if (event === "schedule.cron") base.cron = "0 9 * * 1-5";
  } else if (event === "room.message_created" || event === "comment.created") {
    base.keyword = "";
  }
  return base;
}

function defaultConfig(type: RelayNode["type"], event?: string): Record<string, unknown> {
  if (type === "trigger") return defaultTriggerConfig(event || "room.message_created");
  if (type === "notify") return { member_id: "", message: "" };
  if (type === "wait") {
    // Legacy only — not offered in palette; edges + continue_when replace this.
    return {
      event: "issue.status_changed",
      status: "in_review",
      title_prefix: "[FIX]",
      link_parent: "true",
      same_issue: "false",
    };
  }
  return {
    subject_type: "agent",
    agent_id: "",
    prompt: "",
    include_history: "true",
    continue_when: "task_done",
  };
}

function toFlow(graph: RelayGraph): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = graph.nodes.map((n, i) => ({
    id: n.id,
    type: n.type,
    position: n.position || { x: 80 + (i % 3) * 280, y: 80 + Math.floor(i / 3) * 140 },
    data: { relay: n } satisfies FlowNodeData,
  }));
  const edges: Edge[] = graph.edges.map((e, i) => ({
    id: `e-${e.from}-${e.to}-${i}`,
    source: e.from,
    target: e.to,
    sourceHandle: "out",
    targetHandle: "in",
  }));
  return { nodes, edges };
}

function fromFlow(nodes: Node[], edges: Edge[]): RelayGraph {
  return {
    nodes: nodes.map((n) => {
      const relay = (n.data as FlowNodeData).relay;
      return {
        id: n.id,
        type: relay.type,
        config: relay.config,
        position: { x: n.position.x, y: n.position.y },
      };
    }),
    edges: edges.map((e) => ({ from: e.source, to: e.target })),
  };
}

function CanvasInner({
  workspaceId,
  autoTaskId,
  canManage,
  agents,
  members,
  onBack,
  onSaved,
}: {
  workspaceId: string;
  autoTaskId: string;
  canManage: boolean;
  agents: AgentOption[];
  members: MemberOption[];
  onBack: () => void;
  onSaved: (id: string) => void;
}) {
  const isNew = autoTaskId === "new";
  const { screenToFlowPosition } = useReactFlow();
  const [title, setTitle] = useState("新自动任务");
  const [revision, setRevision] = useState(1);
  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const seed = useMemo(() => toFlow(emptyGraph()), []);
  const [nodes, setNodes, onNodesChange] = useNodesState(seed.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(seed.edges);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (isNew) return;
    let cancelled = false;
    setLoading(true);
    getAutomation(workspaceId, autoTaskId)
      .then((a) => {
        if (cancelled) return;
        setTitle(a.title);
        setRevision(a.revision);
        const next = toFlow(a.graph_json as RelayGraph);
        setNodes(next.nodes);
        setEdges(next.edges);
      })
      .catch((e) => {
        if (!cancelled) setError(e);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, autoTaskId, isNew, setNodes, setEdges]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  const selected = nodes.find((n) => n.id === selectedId);
  const selectedRelay = selected ? (selected.data as FlowNodeData).relay : null;

  const patchSelected = (next: RelayNode) => {
    if (!selectedId) return;
    setNodes((list) =>
      list.map((n) =>
        n.id === selectedId
          ? { ...n, type: next.type, data: { relay: next } satisfies FlowNodeData }
          : n,
      ),
    );
  };

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!canManage) return;
      setEdges((eds) =>
        addEdge({ ...connection, id: `e-${connection.source}-${connection.target}-${Date.now()}` }, eds),
      );
    },
    [canManage, setEdges],
  );

  const onSelectionChange = useCallback((params: OnSelectionChangeParams) => {
    setSelectedId(params.nodes[0]?.id ?? null);
  }, []);

  const onDragStart = (event: DragEvent, payload: PalettePayload) => {
    event.dataTransfer.setData("application/auto-task-node", JSON.stringify(payload));
    event.dataTransfer.effectAllowed = "move";
  };

  const onDragOver = (event: DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    if (!canManage) return;
    let payload: PalettePayload | null = null;
    try {
      payload = JSON.parse(event.dataTransfer.getData("application/auto-task-node")) as PalettePayload;
    } catch {
      return;
    }
    if (!payload) return;
    const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const type: RelayNode["type"] = payload.kind === "trigger" ? "trigger" : payload.type;
    const id = `${type[0]}${Date.now().toString(36)}`;
    const relay: RelayNode = {
      id,
      type,
      config:
        payload.kind === "trigger"
          ? defaultTriggerConfig(payload.event)
          : defaultConfig(payload.type),
    };
    setNodes((list) => [...list, { id, type, position, data: { relay } satisfies FlowNodeData }]);
    setSelectedId(id);
  };

  const removeSelected = () => {
    if (!selectedId || !canManage) return;
    setNodes((list) => list.filter((n) => n.id !== selectedId));
    setEdges((list) => list.filter((e) => e.source !== selectedId && e.target !== selectedId));
    setSelectedId(null);
  };

  const save = async () => {
    if (!canManage) return;
    setSaving(true);
    setError(null);
    const graph = fromFlow(nodes, edges);
    try {
      if (isNew) {
        const created = await createAutomation(workspaceId, {
          title: title.trim() || "未命名自动任务",
          graph_json: graph,
          enabled: true,
        });
        onSaved(created.id);
      } else {
        const updated = await updateAutomation(workspaceId, autoTaskId, {
          title: title.trim(),
          graph_json: graph,
          revision,
        });
        setRevision(updated.revision);
        onSaved(updated.id);
      }
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="auto-flow-loading">加载画布…</div>;

  return (
    <div className="auto-flow-editor" data-fullscreen={fullscreen || undefined}>
      {!fullscreen && (
        <header className="auto-flow-bar">
          <button type="button" className="auto-flow-bar-back" onClick={onBack}>
            ← 列表
          </button>
          <input
            className="auto-flow-bar-title"
            aria-label="自动任务名称"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={!canManage}
            placeholder="未命名自动任务"
          />
          <div className="auto-flow-bar-actions">
            <button
              type="button"
              className="auto-flow-bar-ghost"
              aria-pressed={false}
              onClick={() => setFullscreen(true)}
              title="画布铺满主区域"
            >
              <Maximize2 size={15} />
              <span>铺满</span>
            </button>
            {canManage && (
              <Action primary disabled={saving} onClick={() => void save()}>
                {saving ? "保存中…" : "保存"}
              </Action>
            )}
          </div>
        </header>
      )}
      {fullscreen && (
        <div className="auto-flow-float" role="toolbar" aria-label="画布快捷操作">
          <button
            type="button"
            className="auto-flow-bar-ghost"
            onClick={() => setFullscreen(false)}
            title="退出铺满 (Esc)"
          >
            <Minimize2 size={15} />
            <span>退出</span>
          </button>
          {canManage && (
            <Action primary disabled={saving} onClick={() => void save()}>
              {saving ? "保存中…" : "保存"}
            </Action>
          )}
        </div>
      )}
      <Failure error={error} />
      <div className="auto-flow-workspace">
        <aside className="auto-flow-palette" aria-label="节点面板">
          <h3>触发源</h3>
          <p>按分类拖到画布</p>
          {TRIGGER_CATEGORIES.map((cat) => (
            <div key={cat} className="auto-flow-palette-group">
              <strong>{cat}</strong>
              {TRIGGER_OPTIONS.filter((o) => o.category === cat).map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className="auto-flow-palette-item"
                  data-kind="trigger"
                  draggable={canManage}
                  onDragStart={(e) => onDragStart(e, { kind: "trigger", event: item.value })}
                  disabled={!canManage}
                  title={item.hint}
                >
                  <strong>{item.label}</strong>
                  <span>{item.hint}</span>
                </button>
              ))}
            </div>
          ))}
          <h3>动作</h3>
          <p className="auto-flow-palette-hint">
            连线=做完再往下；多线=并行。人机协同可多挂几个触发（评论 / 进行中 / 审判中 / 完成），各自只走自己的下游。
          </p>
          {(
            [
              { type: "run" as const, label: "请求执行", hint: "派给智能体；默认做完再走下一边" },
              { type: "notify" as const, label: "通知", hint: "提醒某个成员（立刻继续）" },
            ] as const
          ).map((item) => (
            <button
              key={item.type}
              type="button"
              className="auto-flow-palette-item"
              data-kind={item.type}
              draggable={canManage}
              onDragStart={(e) => onDragStart(e, { kind: "action", type: item.type })}
              disabled={!canManage}
            >
              <strong>{item.label}</strong>
              <span>{item.hint}</span>
            </button>
          ))}
        </aside>
        <div className="auto-flow-canvas" onDragOver={onDragOver} onDrop={onDrop}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={flowNodeTypes}
            onNodesChange={canManage ? onNodesChange : undefined}
            onEdgesChange={canManage ? onEdgesChange : undefined}
            onConnect={onConnect}
            onSelectionChange={onSelectionChange}
            fitView
            nodesDraggable={canManage}
            nodesConnectable={canManage}
            elementsSelectable
            deleteKeyCode={canManage ? ["Backspace", "Delete"] : null}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={18} size={1} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>
        <aside className="auto-flow-inspector" aria-label="节点配置">
          <h3>配置</h3>
          {!selectedRelay ? (
            <Empty>点选画布中的节点进行编辑</Empty>
          ) : (
            <>
              {selectedRelay.type === "trigger" ? (
                <TriggerNodeEditor node={selectedRelay} onChange={patchSelected} />
              ) : selectedRelay.type === "wait" ? (
                <WaitNodeEditor node={selectedRelay} onChange={patchSelected} />
              ) : (
                <ActionNodeEditor
                  node={selectedRelay}
                  agents={agents}
                  members={members}
                  onChange={patchSelected}
                />
              )}
              {canManage && (
                <Action size="sm" onClick={removeSelected}>
                  删除节点
                </Action>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

export function AutoTaskCanvas(props: {
  workspaceId: string;
  autoTaskId: string;
  canManage: boolean;
  agents: AgentOption[];
  members: MemberOption[];
  onBack: () => void;
  onSaved: (id: string) => void;
}) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
