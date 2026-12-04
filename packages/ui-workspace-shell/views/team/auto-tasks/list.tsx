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
type SquadOption = { id: string; name: string; mine?: boolean };

export function AutoTasksPanel({
  workspaceId,
  squadId,
  squads = [],
  canManage,
  agents,
  members,
  autoTask,
  onAutoTask,
  onSquadFilter,
}: {
  workspaceId: string;
  /** null = workspace-wide list; string = filter / create under that squad */
  squadId: string | null;
  squads?: SquadOption[];
  canManage: boolean;
  agents: AgentOption[];
  members: MemberOption[];
  autoTask: string | null; // null=list, "new"|id=canvas
  onAutoTask: (id: string | null, squad?: string) => void;
  onSquadFilter?: (squadId: string) => void;
}) {
  const [items, setItems] = useState<Automation[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [runsFor, setRunsFor] = useState<string | null>(null);
  const [runs, setRuns] = useState<{ id: string; status: string; skip_reason: string; created_at: string }[]>([]);
  const [pickSquad, setPickSquad] = useState(false);

  const squadName = (id: string) => squads.find((s) => s.id === id)?.name || id;

  const reload = () => {
    setLoading(true);
    listAutomations(workspaceId, squadId || undefined)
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
    const canvasSquad =
      autoTask === "new"
        ? squadId || ""
        : items.find((a) => a.id === autoTask)?.squad_id || squadId || "";
    if (autoTask === "new" && !canvasSquad) {
      return (
        <section className="team-squad-section auto-task-list">
          <div className="team-squad-section-title">
            <h2>新建自动任务</h2>
            <Action size="sm" onClick={() => onAutoTask(null)}>
              取消
            </Action>
          </div>
          <p className="auto-task-canvas-hint">先选择这条自动任务归属的小队（执行主体 / 权限边界）。</p>
          {!squads.length ? (
            <Empty>还没有小队。请先创建智能体小队，再来配置自动任务。</Empty>
          ) : (
            <ul className="auto-task-rows">
              {squads.map((s) => (
                <li key={s.id} className="auto-task-row">
                  <button type="button" className="auto-task-row-main" onClick={() => onAutoTask("new", s.id)}>
                    <strong>{s.name}</strong>
                    <span>{s.mine ? "我创建的" : "可选"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      );
    }
    return (
      <AutoTaskCanvas
        workspaceId={workspaceId}
        squadId={canvasSquad}
        squadLabel={squadName(canvasSquad)}
        autoTaskId={autoTask}
        canManage={canManage}
        agents={agents}
        members={members}
        onBack={() => {
          onAutoTask(null);
          reload();
        }}
        onSaved={(id) => {
          onAutoTask(id, canvasSquad);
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
        <div className="auto-task-list-tools">
          {onSquadFilter && squads.length > 0 && (
            <label className="auto-task-squad-filter">
              <span className="sr-only">按小队筛选</span>
              <select
                value={squadId || ""}
                onChange={(e) => onSquadFilter(e.target.value)}
              >
                <option value="">全部小队</option>
                {squads.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {canManage && (
            <Action
              size="sm"
              primary
              onClick={() => {
                if (squadId) onAutoTask("new", squadId);
                else if (squads.length === 1) onAutoTask("new", squads[0].id);
                else setPickSquad(true);
              }}
            >
              新建
            </Action>
          )}
        </div>
      </div>
      {pickSquad && (
        <div className="auto-task-pick-squad">
          <p>选择归属小队</p>
          <div className="auto-task-pick-squad-list">
            {squads.map((s) => (
              <Action
                key={s.id}
                size="sm"
                onClick={() => {
                  setPickSquad(false);
                  onAutoTask("new", s.id);
                }}
              >
                {s.name}
              </Action>
            ))}
            <Action size="sm" onClick={() => setPickSquad(false)}>
              取消
            </Action>
          </div>
        </div>
      )}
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
              <button type="button" className="auto-task-row-main" onClick={() => onAutoTask(a.id, a.squad_id)}>
                <strong>{a.title}</strong>
                <span>
                  {squadName(a.squad_id)} · {triggerSummary(g)} · {actionSummary(g)}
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
