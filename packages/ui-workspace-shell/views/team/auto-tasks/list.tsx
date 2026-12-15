import { useEffect, useState } from "react";
import { Plus, Workflow } from "lucide-react";
import { Action, Failure } from "../ui";
import {
  actionSummary,
  deleteAutomation,
  listAutomations,
  listRuns,
  triggerSummary,
  updateAutomation,
  type Automation,
} from "./api";
import { AutoTaskCanvas } from "./canvas";

type AgentOption = { id: string; name: string };
type MemberOption = { user_id: string; name: string };

export function AutoTasksPanel({
  workspaceId,
  canManage,
  currentUserId,
  agents,
  members,
  autoTask,
  onAutoTask,
}: {
  workspaceId: string;
  canManage: boolean;
  currentUserId?: string;
  agents: AgentOption[];
  members: MemberOption[];
  autoTask: string | null;
  onAutoTask: (id: string | null) => void;
}) {
  const [items, setItems] = useState<Automation[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [runsFor, setRunsFor] = useState<string | null>(null);
  const [runs, setRuns] = useState<{ id: string; status: string; skip_reason: string; created_at: string }[]>([]);

  const reload = () => {
    setLoading(true);
    listAutomations(workspaceId)
      .then(setItems)
      .catch(setError)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  useEffect(() => {
    if (!runsFor) return;
    listRuns(workspaceId, runsFor)
      .then((r) => setRuns(r.runs))
      .catch(setError);
  }, [workspaceId, runsFor]);

  if (autoTask) {
    return (
      <AutoTaskCanvas
        workspaceId={workspaceId}
        autoTaskId={autoTask}
        canManage={canManage}
        agents={agents}
        members={members}
        onBack={() => {
          onAutoTask(null);
          reload();
        }}
        onSaved={(id) => {
          onAutoTask(id);
          reload();
        }}
      />
    );
  }

  return (
    <section className="auto-task-home">
      <header className="auto-task-home-header" data-guide-target="auto-tasks-header">
        <div>
          <h1>自动任务</h1>
          <p>监听群聊、任务与定时事件，自动通知或请求智能体执行。</p>
        </div>
        {canManage && (
          <Action primary onClick={() => onAutoTask("new")} data-guide-target="auto-tasks-create">
            <Plus size={16} />
            新建自动任务
          </Action>
        )}
      </header>
      <Failure error={error} retry={reload} />
      {loading ? (
        <div className="auto-task-home-state">加载中…</div>
      ) : items.length === 0 ? (
        <div className="auto-task-home-empty">
          <span className="auto-task-home-empty-icon" aria-hidden="true">
            <Workflow size={28} />
          </span>
          <h2>还没有自动任务</h2>
          <p>从「新人入群」「群新消息」等触发源开始，在画布上拖拽连线编排。</p>
          {canManage && (
            <Action primary onClick={() => onAutoTask("new")} data-guide-target="auto-tasks-create">
              <Plus size={16} />
              创建第一条
            </Action>
          )}
        </div>
      ) : (
        <ul className="auto-task-home-list">
          {items.map((a) => {
            const graph = a.graph_json as { nodes?: unknown[]; edges?: unknown[] };
            const g = {
              nodes: (graph.nodes || []) as Parameters<typeof triggerSummary>[0]["nodes"],
              edges: (graph.edges || []) as Parameters<typeof triggerSummary>[0]["edges"],
            };
            const mine = !!currentUserId && a.created_by === currentUserId;
            return (
              <li key={a.id} className="auto-task-home-item" data-on={a.enabled}>
                <button type="button" className="auto-task-home-item-main" onClick={() => onAutoTask(a.id)}>
                  <strong>{a.title}</strong>
                  <span>
                    {triggerSummary(g)}
                    <i aria-hidden="true">→</i>
                    {actionSummary(g)}
                  </span>
                </button>
                <div className="auto-task-home-item-meta">
                  <em data-on={a.enabled}>{a.enabled ? "启用中" : "已停用"}</em>
                  {mine && <em>我创建的</em>}
                  <time dateTime={a.updated_at}>{new Date(a.updated_at).toLocaleString()}</time>
                </div>
                <div className="auto-task-home-item-actions">
                  {canManage && (
                    <Action
                      size="sm"
                      onClick={() =>
                        void updateAutomation(workspaceId, a.id, {
                          enabled: !a.enabled,
                          revision: a.revision,
                        })
                          .then(reload)
                          .catch(setError)
                      }
                    >
                      {a.enabled ? "停用" : "启用"}
                    </Action>
                  )}
                  <Action size="sm" onClick={() => setRunsFor(runsFor === a.id ? null : a.id)}>
                    记录
                  </Action>
                  {canManage && (
                    <Action
                      size="sm"
                      onClick={() => {
                        if (!confirm(`删除自动任务「${a.title}」？`)) return;
                        void deleteAutomation(workspaceId, a.id).then(reload).catch(setError);
                      }}
                    >
                      删除
                    </Action>
                  )}
                </div>
                {runsFor === a.id && (
                  <div className="auto-task-home-runs">
                    {runs.length === 0 ? (
                      <p>暂无运行记录</p>
                    ) : (
                      <ul>
                        {runs.map((r) => (
                          <li key={r.id}>
                            <code>{r.status}</code>
                            <span>{new Date(r.created_at).toLocaleString()}</span>
                            {r.skip_reason ? <small>{r.skip_reason}</small> : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
