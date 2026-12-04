import { useSearchParams } from "react-router-dom";
import { useTeam } from "../client";
import { useTeamPeople } from "../tasks";
import { AutoTasksPanel } from "./list";

export function AutoTasksPage() {
  const { workspace, user } = useTeam();
  const people = useTeamPeople();
  const [params, setParams] = useSearchParams();
  const autoTask = params.get("autoTask");
  const canManage = !!people.role;
  const editing = !!autoTask;

  const openTask = (task: string | null) => {
    const next: Record<string, string> = { view: "auto-tasks" };
    if (task) next.autoTask = task;
    setParams(next);
  };

  return (
    <div className="auto-task-shell" data-editing={editing || undefined}>
      <AutoTasksPanel
        workspaceId={workspace.id}
        canManage={canManage}
        currentUserId={user.id}
        agents={(people.agents.data || [])
          .filter((a) => !a.archived_at)
          .map((a) => ({ id: a.id, name: a.name }))}
        members={(people.members.data || []).map((m) => ({
          user_id: m.user_id,
          name: people.name(m.user_id) || m.user_id,
        }))}
        autoTask={autoTask}
        onAutoTask={openTask}
      />
    </div>
  );
}
