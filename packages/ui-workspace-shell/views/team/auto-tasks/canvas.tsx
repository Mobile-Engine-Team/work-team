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
import { Action, Empty, Failure, Field, Input } from "../ui";
import {
  createAutomation,
  emptyGraph,
  getAutomation,
  updateAutomation,
  type RelayGraph,
  type RelayNode,
} from "./api";
import { ActionNodeEditor, TriggerNodeEditor } from "./nodes";
import { flowNodeTypes, type FlowNodeData } from "./flow-nodes";

type AgentOption = { id: string; name: string };
type MemberOption = { user_id: string; name: string };

const PALETTE: { type: RelayNode["type"]; label: string; hint: string }[] = [
  { type: "trigger", label: "触发源", hint: "群消息 / 任务事件 / 定时" },
  { type: "run", label: "请求执行", hint: "派给队长或智能体" },
  { type: "notify", label: "通知", hint: "提醒某个成员" },
];

function defaultConfig(type: RelayNode["type"]): Record<string, unknown> {
  if (type === "trigger") return { event: "room.message_created", keyword: "" };
  if (type === "notify") return { member_id: "", message: "" };
  return { subject_type: "squad_leader", agent_id: "", prompt: "" };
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
  squadId,
  squadLabel,
  autoTaskId,
  canManage,
  agents,
  members,
  onBack,
  onSaved,
}: {
  workspaceId: string;
  squadId: string;
  squadLabel?: string;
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
      setEdges((eds) => addEdge({ ...connection, id: `e-${connection.source}-${connection.target}-${Date.now()}` }, eds));
    },
    [canManage, setEdges],
  );

  const onSelectionChange = useCallback((params: OnSelectionChangeParams) => {
    setSelectedId(params.nodes[0]?.id ?? null);
  }, []);

  const onDragStart = (event: DragEvent, type: RelayNode["type"]) => {
    event.dataTransfer.setData("application/auto-task-node", type);
    event.dataTransfer.effectAllowed = "move";
  };

  const onDragOver = (event: DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    if (!canManage) return;
    const type = event.dataTransfer.getData("application/auto-task-node") as RelayNode["type"];
    if (!type) return;
    const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const id = `${type[0]}${Date.now().toString(36)}`;
    const relay: RelayNode = { id, type, config: defaultConfig(type) };
    setNodes((list) => [
      ...list,
      { id, type, position, data: { relay } satisfies FlowNodeData },
    ]);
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
          squad_id: squadId,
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

  if (loading) return <Empty>加载画布…</Empty>;

  return (
    <div className="auto-flow-editor">
      <div className="auto-task-canvas-toolbar">
        <button type="button" onClick={onBack}>
          ← 返回列表
        </button>
        <Field label="名称">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} disabled={!canManage} />
        </Field>
        {canManage && (
          <Action primary disabled={saving} onClick={() => void save()}>
            {saving ? "保存中…" : "保存"}
          </Action>
        )}
      </div>
      <Failure error={error} />
      <p className="auto-task-canvas-hint">
        {squadLabel ? `归属小队：${squadLabel}。` : ""}
        从左侧拖入节点，在画布上连线编排；点选节点后在右侧改配置。
      </p>
      <div className="auto-flow-workspace">
        <aside className="auto-flow-palette" aria-label="节点面板">
          <h3>节点</h3>
          <p>拖到画布添加</p>
          {PALETTE.map((item) => (
            <button
              key={item.type}
              type="button"
              className="auto-flow-palette-item"
              data-kind={item.type}
              draggable={canManage}
              onDragStart={(e) => onDragStart(e, item.type)}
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
  squadId: string;
  squadLabel?: string;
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
