import type { WorkspaceSessionGroup } from "../../../../app/types";

export type SessionListItem = WorkspaceSessionGroup["sessions"][number];

export const isSessionArchived = (session: SessionListItem): boolean =>
  typeof session.time?.archived === "number" && session.time.archived > 0;

export const sessionRecency = (session: SessionListItem): number =>
  session.time?.updated ?? session.time?.created ?? 0;
