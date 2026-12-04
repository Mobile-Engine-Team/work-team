import { useEffect, useState } from "react";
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

type AgentOption = { id: string; name: string };
type MemberOption = { user_id: string; name: string };

export function AutoTaskCanvas({
  workspaceId,
  squadId,
  autoTaskId,
  canManage,
  agents,
  members,
  onBack,
  onSaved,
}: {
  workspaceId: string;
  squadId: string;
  autoTaskId: string; // "new" | uuid
  canManage: boolean;
  agents: AgentOption[];
  members: MemberOption[];
  onBack: () => void;
  onSaved: (id: string) => void;
}) {
  const isNew = autoTaskId === "new";
  const [title, setTitle] = useState("新自动任务");
  const [graph, setGraph] = useState<RelayGraph>(emptyGraph());
  const [revision, setRevision] = useState(1);
  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isNew) return;
    let cancelled = false;
    setLoading(true);
    getAutomation(workspaceId, autoTaskId)
      .then((a) => {
        if (cancelled) return;
        setTitle(a.title);
        setGraph(a.graph_json as RelayGraph);
        setRevision(a.revision);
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
  }, [workspaceId, autoTaskId, isNew]);

  const patchNode = (id: string, next: RelayNode) => {
    setGraph((g) => ({
      ...g,
      nodes: g.nodes.map((n) => (n.id === id ? next : n)),
    }));
  };

  const save = async () => {
    if (!canManage) return;
    setSaving(true);
    setError(null);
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

  const trigger = graph.nodes.find((n) => n.type === "trigger");
  const action = graph.nodes.find((n) => n.type === "notify" || n.type === "run");

  if (loading) return <Empty>加载画布…</Empty>;

  return (
    <div className="auto-task-canvas">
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
      <p className="auto-task-canvas-hint">触发源 → 动作。请求执行必须填写提示词；保存后按最新画布命中。</p>
      <div className="auto-task-canvas-flow">
        {trigger ? (
          <TriggerNodeEditor node={trigger} onChange={(n) => patchNode(trigger.id, n)} />
        ) : (
          <Empty>缺少触发节点</Empty>
        )}
        <div className="auto-task-canvas-arrow" aria-hidden="true">
          →
        </div>
        {action ? (
          <ActionNodeEditor
            node={action}
            agents={agents}
            members={members}
            onChange={(n) => patchNode(action.id, n)}
          />
        ) : (
          <Empty>缺少动作节点</Empty>
        )}
      </div>
    </div>
  );
}
