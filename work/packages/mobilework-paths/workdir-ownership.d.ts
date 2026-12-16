export const WORKDIR_OWNERSHIP_SCHEMA: 1;

export type WorkdirOwnershipOrigin = "local" | "default" | "automation" | "relocate" | "migrate";

export interface WorkdirOwnershipEntry {
  path: string;
  ownerAccountId: string;
  workspaceId?: string;
  origin?: WorkdirOwnershipOrigin;
  claimedAt: number;
}

export type OwnershipConflictRule = "occupied" | "inside_other" | "covers_other";

export interface OwnershipConflict {
  rule: OwnershipConflictRule;
  entry: WorkdirOwnershipEntry;
}

export type WorkspacePathConflict = OwnershipConflict | { rule: "shared_parent"; entry: null };
export function isReservedWorkspaceParent(candidatePath: string, storageRoot?: string): boolean;
export function findWorkspacePathConflict(
  candidatePath: string,
  entries: WorkdirOwnershipEntry[],
  accountId: string,
  storageRoot?: string,
): WorkspacePathConflict | null;

export function normalizeOwnedPath(value: string): string;
export function normalizeWorkdirOwnershipEntries(
  entries: WorkdirOwnershipEntry[],
  storageRoot?: string,
): WorkdirOwnershipEntry[];
export function findOwnershipConflict(
  candidatePath: string,
  entries: WorkdirOwnershipEntry[],
  accountId: string,
): OwnershipConflict | null;
export function readWorkdirOwnershipEntries(env?: NodeJS.ProcessEnv): Promise<WorkdirOwnershipEntry[]>;
export function appendWorkdirOwnershipEntries(
  newEntries: WorkdirOwnershipEntry[],
  env?: NodeJS.ProcessEnv,
): Promise<void>;
