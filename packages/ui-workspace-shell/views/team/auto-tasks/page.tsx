import { useSearchParams } from "react-router-dom";
import { useTeam } from "../client";
import { useTeamPeople } from "../tasks";
import { AutoTasksPanel } from "./list";

export function AutoTasksPage() {
  const { workspace, user } = useTeam();
  const people = useTeamPeople();
  const [params, setParams] = useSearchParams();
  const autoTask = params.get("autoTask");
  const squadFilter = params.get("squad") || "";
  const squads = (people.squads.data || []).filter((s) => !s.archived_at);
  const canManage =
    people.role === "owner" ||
    people.role === "admin" ||
    squads.some((s) => s.creator_id === user.id);

  const openTask = (task: string | null, squad?: string) => {
    const next: Record<string, string> = { view: "auto-tasks" };
    if (squad) next.squad = squad;
    else if (squadFilter) next.squad = squadFilter;
    if (task) next.autoTask = task;
    setParams(next);
  };

  return (
    <div className="team-squad-detail auto-task-standalone">
      <div className="team-squad-toolbar">
        <div className="team-squad-breadcrumb">
          <strong>自动任务</strong>
        </div>
      </div>
      <div className="team-squad-main auto-task-page">
        <AutoTasksPanel
          workspaceId={workspace.id}
          squadId={squadFilter || null}
          squads={squads.map((s) => ({ id: s.id, name: s.name, mine: s.creator_id === user.id }))}
          canManage={canManage}
          agents={(people.agents.data || [])
            .filter((a) => !a.archived_at)
            .map((a) => ({ id: a.id, name: a.name }))}
          members={(people.members.data || []).map((m) => ({
            user_id: m.user_id,
            name: people.name(m.user_id) || m.user_id,
          }))}
          autoTask={autoTask}
          onAutoTask={(task, squad) => openTask(task, squad)}
          onSquadFilter={(id) => {
            const next: Record<string, string> = { view: "auto-tasks" };
            if (id) next.squad = id;
            setParams(next);
          }}
        />
      </div>
    </div>
  );
}
