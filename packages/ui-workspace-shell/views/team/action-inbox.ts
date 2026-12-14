import { z } from "zod";
import { useQueries } from "@tanstack/react-query";
import type { Workspace } from "@multica/core/types";
import { InboxItemListSchema } from "@multica/core/api/schemas";
import { request } from "../workbench/api";

const schema = z.array(InboxItemListSchema.element.extend({
  created_at:z.string().refine(value=>Number.isFinite(Date.parse(value))),
  details:z.object({
    mentioned:z.union([z.boolean(),z.string()]).optional(),
    room_id:z.string().optional(), message_id:z.string().optional(),
    invitation_id:z.string().optional(), invitation_status:z.string().optional(),
    project_id:z.string().optional(), comment_id:z.string().optional(),
    room_title:z.string().optional(), message_preview:z.string().optional(), sender_name:z.string().optional(),
    confirmation_id:z.string().uuid().optional(),
    runtime_id:z.string().uuid().optional(),
  }).nullish(),
}));
export type ActionInboxItem = z.infer<typeof schema>[number];

export const actionInboxKey = (userId:string, workspaceId:string, processed:boolean) =>
  ["team", "action-inbox", userId, workspaceId, processed] as const;

export function useActionInbox(userId:string, teams:Workspace[], processed = false, refreshWhileOpen = false) {
  return useQueries({
    queries: teams.filter(team => team.kind !== "personal").map(team => ({
      queryKey: actionInboxKey(userId,team.id,processed),
      queryFn: () => request(team.id,`/inbox-actions?processed=${processed}`,schema),
      enabled: !!userId,
      refetchInterval: 5000,
      refetchIntervalInBackground: refreshWhileOpen && !processed,
      staleTime: 3000,
      gcTime: 0,
      retry: false,
    })),
  });
}

export function actionInboxTarget(item:ActionInboxItem, slug:string) {
  const base = `/team/${slug}`;
  const d = item.details || {};
  if (d.invitation_id && d.invitation_status === "pending")
    return base + "?invitation=" + encodeURIComponent(d.invitation_id);
  if (d.invitation_id && d.invitation_status === "accepted")
    return base + "?view=settings&members=1";
  if (d.room_id) return base + "?" + new URLSearchParams({
    view:"rooms", room:d.room_id, ...(d.message_id ? {message:d.message_id} : {}),
  });
  if (item.type === "blueprint_cancellation" && d.project_id)
    return base + "?" + new URLSearchParams({
      view:"projects", project:d.project_id, section:"blueprint", ...(item.issue_id ? {focusIssue:item.issue_id} : {}),
    });
  if (item.issue_id)
    return base + "/issue/" + item.issue_id + (d.comment_id ? "?comment=" + encodeURIComponent(d.comment_id) : "");
  if (d.project_id)
    return base + "?" + new URLSearchParams({view:"projects",project:d.project_id});
  if (item.type === "member_departure" && d.runtime_id)
    return base + "?view=agents";
}

