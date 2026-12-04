import { useEffect, useState } from "react";
import { Action, Empty, Failure } from "../ui";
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
  squadId,
  canManage,
  agents,
  members,
  autoTask,
  onAutoTask,
}: {
  workspaceId: string;
  squadId: string;
  canManage: boolean;
  agents: AgentOption[];
  members: MemberOption[];
  autoTask: string | null; // null=list, "new"|id=canvas
  onAutoTask: (id: string | null) => void;
}) {
  const [items, setItems] = useState<Automation[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [runsFor, setRunsFor] = useState<string | null>(null);
  const [runs, setRuns] = useState<{ id: string; status: string; skip_reason: string; created_at: string }[]>([]);

  const reload = () => {
    setLoading(true);
    listAutomations(workspaceId, squadId)
      .then(setItems)
      .catch(setError)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, squadId]);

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
        squadId={squadId}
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
    <section className="team-squad-section auto-task-list">
      <div className="team-squad-section-title">
        <h2>
          自动任务 <small>{items.length || "—"}</small>
        </h2>
        {canManage && (
          <Action size="sm" primary onClick={() => onAutoTask("new")}>
            新建
          </Action>
        )}
      </div>
      <Failure error={error} retry={reload} />
      {loading && <Empty>加载中…</Empty>}
      {!loading && items.length === 0 && (
        <Empty>还没有自动任务。可用对话技能创建，或点「新建」在画布配置。</Empty>
      )}
      <ul className="auto-task-rows">
        {items.map((a) => {
          const graph = a.graph_json as { nodes?: unknown[]; edges?: unknown[] };
          const g = {
            nodes: (graph.nodes || []) as Parameters<typeof triggerSummary>[0]["nodes"],
            edges: (graph.edges || []) as Parameters<typeof triggerSummary>[0]["edges"],
          };
          return (
            <li key={a.id} className="auto-task-row">
              <button type="button" className="auto-task-row-main" onClick={() => onAutoTask(a.id)}>
                <strong>{a.title}</strong>
                <span>
                  {triggerSummary(g)} · {actionSummary(g)}
                </span>
              </button>
              <div className="auto-task-row-actions">
                <span data-on={a.enabled}>{a.enabled ? "启用" : "停用"}</span>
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
                  运行记录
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
                <div className="auto-task-runs">
                  {runs.length === 0 ? (
                    <Empty>暂无运行记录</Empty>
                  ) : (
                    <ul>
                      {runs.map((r) => (
                        <li key={r.id}>
                          <code>{r.status}</code> {new Date(r.created_at).toLocaleString()}
                          {r.skip_reason ? ` · ${r.skip_reason}` : ""}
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
    </section>
  );
}
