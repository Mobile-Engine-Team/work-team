import { z } from "zod";
import { IssueSchema } from "@multica/core/api/schemas";
import type { Issue, UpdateIssueRequest, TimelineEntry, Attachment } from "@multica/core/types";
import { teamServer } from "./client";
import { teamFetch } from "./request-transport";

export const isArchivedTask = (issue: Pick<Issue, "metadata">) =>
  typeof issue.metadata.workbench_archived_at === "string";

const archiveLabelList = z.array(z.string());

export const archivedTaskLabels = (issue: Pick<Issue, "metadata">): string[] => {
  const labels = issue.metadata.workbench_archive_labels;
  if (!isArchivedTask(issue) || typeof labels !== "string") return [];
  try {
    const parsed = archiveLabelList.safeParse(JSON.parse(labels));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
};

async function historyRequest(workspaceID: string, id: string, method: string, data?: unknown, suffix = "") {
  const response = await teamFetch(`${teamServer}/api/workbench/task-history/${encodeURIComponent(id)}${suffix}`, {
    method,
    headers: { "X-Workspace-ID": workspaceID, ...(data === undefined || data instanceof FormData ? {} : { "Content-Type": "application/json" }) },
    ...(data === undefined ? {} : { body: data instanceof FormData ? data : JSON.stringify(data) }),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    throw new Error(typeof details?.error === "string" ? details.error : `归档任务操作失败（${response.status}）`);
  }
  return response;
}

const historyIssueSchema = IssueSchema.pick({
  id: true, workspace_id: true, number: true, identifier: true, title: true, description: true, status: true,
  assignee_id: true, creator_id: true, position: true, project_id: true, parent_issue_id: true,
  stage: true, start_date: true, due_date: true, metadata: true, created_at: true, updated_at: true,
  last_activity_at: true, status_name: true, properties: true,
}).strip().extend({
  priority: z.enum(["none", "low", "medium", "high", "urgent"]),
  assignee_type: z.enum(["member", "agent", "squad"]).nullable(),
  creator_type: z.literal("member"),
  status_category: z.enum(["unstarted", "started", "done", "closed"]).optional().catch(undefined),
  revision: z.number().int().positive(),
});
export const readArchivedTask = async (workspaceID: string, id: string): Promise<Issue> =>
  historyIssueSchema.parse(await (await historyRequest(workspaceID, id, "GET")).json());

export async function updateArchivedTask(workspaceID: string, id: string, patch: UpdateIssueRequest & { label_names?: string[] }) {
  await historyRequest(workspaceID, id, "PUT", patch);
}

export async function deleteArchivedTask(workspaceID: string, id: string, revision?: number) {
  await historyRequest(workspaceID, id, "DELETE", { expected_revision: revision });
}

export const archiveAgentRuns = z.array(z.object({id:z.string().uuid(),name:z.string(),status:z.enum(["queued","running","failed"]),failure:z.string(),can_retry:z.boolean()}));
export async function retryHistoryCommentAgent(workspaceID:string, id:string, run:string) {
  await historyRequest(workspaceID,id,"POST",{retry_run_id:run},"/comments");
}
const archiveEntries = z.array(z.object({
  id: z.string(), type: z.literal("comment"), actor_type: z.enum(["member","agent"]), actor_id: z.string(), actor_name:z.string().optional(),
  details:z.object({archive_agent_runs:archiveAgentRuns}).optional(),
  content: z.string(), created_at: z.string(), parent_id: z.string().optional(),
  attachments: z.array(z.object({ id: z.string(), filename: z.string(), size_bytes: z.number() })),
}));
export async function archivedTaskTimeline(workspaceID: string, id: string): Promise<TimelineEntry[]> {
  const res = await historyRequest(workspaceID, id, "GET", undefined, "/comments");
  return archiveEntries.parse(await res.json()).map(c => ({ ...c, attachments: c.attachments.map(f => ({
    ...historyAttachment(workspaceID, id, f.id, f.filename, f.size_bytes), comment_id: c.id, uploader_id: c.actor_id, created_at: c.created_at,
  })) }));
}
export function historyAttachment(ws: string, id: string, fileID: string, name: string, bytes: number): Attachment {
  return {
    id: fileID, filename: name, size_bytes: bytes, workspace_id: ws, issue_id: id, comment_id: null,
    chat_session_id: null, chat_message_id: null, uploader_type: "member", uploader_id: "", content_type: "", created_at: "",
    url: "", download_url: "", markdown_url: "",
  };
}
export async function postHistoryComment(workspaceID: string, id: string, data: {request_id: string; content: string; parent_id?: string}, files: File[]) {
  const form = new FormData();
  form.set("comment", JSON.stringify(data));
  for (const file of files) form.append("files", file, file.name);
  return historyRequest(workspaceID, id, "POST", form, "/comments");
}
export async function archivedTaskFile(workspaceID: string, id: string, fileId: string) {
  return (await historyRequest(workspaceID, id, "GET", undefined, "/files/" + encodeURIComponent(fileId))).blob();
}

const ids = z.array(z.string().uuid());
export async function archivedTaskPins(workspaceID: string) {
  return ids.parse(await (await historyRequest(workspaceID, "pins", "GET")).json());
}
export async function archivedTaskSubscribers(workspaceID: string, id: string) {
  const members = ids.parse(await (await historyRequest(workspaceID, id, "GET", undefined, "/subscribers")).json());
  return members.map(user_id => ({ user_type: "member" as const, user_id }));
}
export async function setArchivedTaskPreference(workspaceID: string, id: string, kind: "pin" | "subscription", enabled: boolean, userID?: string) {
  await historyRequest(workspaceID, id, "PUT", { kind, enabled, user_id: userID }, "/preference");
}
