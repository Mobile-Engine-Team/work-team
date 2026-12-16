import { isBusySessionActivityStatus } from "../session/status/session-activity-store";
import type { SessionActivityStatus } from "../session/status/session-activity-store";
import type { ExpertPackageSource } from "./expert-handoff";
import type { SessionExpertBinding } from "./expert-manager-session";

type SessionStatuses = Record<string, Record<string, SessionActivityStatus>>;
type MyExpertSendIdentity = {
  packageSource?: ExpertPackageSource;
  slug?: string;
  displayName?: string;
  name?: string;
};

const deletingSlugs = new Set<string>();
const activeSends = new Map<string, number>();

export function hasRunningMyExpertSession(
  slug: string,
  bindings: SessionExpertBinding[],
  statusesByWorkspaceId: SessionStatuses,
): boolean {
  return bindings.some((binding) => {
    if (binding.packageSource !== "my-experts" || binding.slug !== slug) return false;
    const status = statusesByWorkspaceId[binding.workspaceId]?.[binding.sessionId];
    return status !== undefined && isBusySessionActivityStatus(status);
  });
}

export function beginMyExpertDeletion(
  slug: string,
  hasRunningSession: boolean,
): { ok: true } | { ok: false; errorCode: "expert-running" | "delete-in-progress" } {
  if (deletingSlugs.has(slug)) return { ok: false, errorCode: "delete-in-progress" };
  if (hasRunningSession || (activeSends.get(slug) ?? 0) > 0) {
    return { ok: false, errorCode: "expert-running" };
  }
  deletingSlugs.add(slug);
  return { ok: true };
}

export function finishMyExpertDeletion(slug: string): void {
  deletingSlugs.delete(slug);
}

export function isMyExpertDeleting(slug: string): boolean {
  return deletingSlugs.has(slug);
}

export function beginMyExpertSend(binding: MyExpertSendIdentity | null | undefined): () => void {
  if (!binding || binding.packageSource !== "my-experts") return () => undefined;
  const { slug } = binding;
  if (!slug) return () => undefined;
  if (deletingSlugs.has(slug)) {
    throw new Error(`专家正在删除，请稍后重试：${binding.displayName || binding.name || slug}`);
  }
  activeSends.set(slug, (activeSends.get(slug) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (activeSends.get(slug) ?? 1) - 1;
    if (remaining > 0) activeSends.set(slug, remaining);
    else activeSends.delete(slug);
  };
}
