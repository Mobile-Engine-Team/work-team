import { teamApi } from "./client";

/** When the assignee is an agent or squad, the write should enqueue execution. */
export function suppressRunForAssignee(type: string | null | undefined): boolean {
  return type !== "agent" && type !== "squad";
}

/** Map UI assignee values (`agent:uuid` / `squad:uuid`) to `/api/task-drafts` agent_id. */
export function resolveTaskDraftAgentId(
  choice: string,
  agents?: { id: string; system_key?: string | null }[],
): string {
  if (choice.startsWith("squad:")) return choice;
  const id = choice.startsWith("agent:") ? choice.slice(6) : choice;
  if (id === "work" || agents?.some((a) => a.id === id && a.system_key === "mobilework")) return "work";
  return id;
}

export async function waitForTaskDraft(id: string) {
  for (;;) {
    const result = await teamApi.getTaskDraft(id);
    if (result.status === "succeeded" || result.status === "failed" || result.status === "cancelled") {
      return result;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
