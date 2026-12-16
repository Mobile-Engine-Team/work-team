import { MOBILEWORK_EXPERT_MANAGER_SKILL_ID } from "./expert-manager-handoff";

export type SessionExpertBinding = {
  workspaceId: string;
  sessionId: string;
  packageSource: "preset" | "my-experts";
  kind: "expert" | "team";
  slug: string;
  primaryAgentId: string;
  displayName: string;
  revision: string;
};

export type ExpertManagerChangeProposal = {
  proposalId: string;
  slug: string;
  expectedRevision: string;
  proposedRevision: string;
  summary: string;
  diff: string;
  expiresAt: number;
};

export type ExpertManagerStructuredProposal = {
  version: 1;
  manifest: Record<string, unknown>;
  resourceUpdates: Array<{ path: string; content: string }>;
};

export type ExpertManagerTransactionReceipt = {
  ok: boolean;
  slug?: string;
  kind?: "expert" | "team";
  primaryAgentId?: string;
  previousRevision?: string;
  revision?: string;
  validator?: "passed" | "failed" | "not-run";
  sourceChanged?: boolean;
  errorCode?: string;
  error?: string;
};

const STORAGE_KEY = "mobilework.sessionExpertBindings.v1";
const EFFECTIVE_REVISION_KEY = "mobilework.expertEffectiveRevisions.v1";
export const SESSION_EXPERT_BINDING_EVENT = "mobilework:session-expert-binding";

function bindingKey(workspaceId: string, sessionId: string): string {
  return `${encodeURIComponent(workspaceId)}::${encodeURIComponent(sessionId)}`;
}

function parseBinding(value: unknown): SessionExpertBinding | null {
  if (!value || typeof value !== "object") return null;
  const workspaceId = Reflect.get(value, "workspaceId");
  const sessionId = Reflect.get(value, "sessionId");
  const packageSource = Reflect.get(value, "packageSource");
  const kind = Reflect.get(value, "kind");
  const slug = Reflect.get(value, "slug");
  const primaryAgentId = Reflect.get(value, "primaryAgentId");
  const displayName = Reflect.get(value, "displayName");
  const revision = Reflect.get(value, "revision");
  if (
    typeof workspaceId !== "string" || !workspaceId.trim()
    || typeof sessionId !== "string" || !sessionId.trim()
    || (packageSource !== "preset" && packageSource !== "my-experts")
    || (kind !== "expert" && kind !== "team")
    || typeof slug !== "string" || !slug.trim()
    || typeof primaryAgentId !== "string" || !primaryAgentId.trim()
    || typeof displayName !== "string" || !displayName.trim()
    || typeof revision !== "string"
  ) {
    return null;
  }
  return {
    workspaceId: workspaceId.trim(),
    sessionId: sessionId.trim(),
    packageSource,
    kind,
    slug: slug.trim(),
    primaryAgentId: primaryAgentId.trim(),
    displayName: displayName.trim(),
    revision: revision.trim(),
  };
}

function readBindings(): Map<string, SessionExpertBinding> {
  const bindings = new Map<string, SessionExpertBinding>();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return bindings;
    for (const value of Object.values(parsed)) {
      const binding = parseBinding(value);
      if (binding) bindings.set(bindingKey(binding.workspaceId, binding.sessionId), binding);
    }
  } catch {
    // Treat damaged legacy state as empty; the next summon writes a clean map.
  }
  return bindings;
}

function writeBindings(bindings: Map<string, SessionExpertBinding>): void {
  const serialized = Object.fromEntries(bindings);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(serialized));
  window.dispatchEvent(new CustomEvent(SESSION_EXPERT_BINDING_EVENT));
}

export function listSessionExpertBindings(): SessionExpertBinding[] {
  return [...readBindings().values()];
}

export function setSessionExpertBinding(binding: SessionExpertBinding): void {
  const parsed = parseBinding(binding);
  if (!parsed) throw new Error("Invalid session expert binding");
  const bindings = readBindings();
  bindings.set(bindingKey(parsed.workspaceId, parsed.sessionId), parsed);
  writeBindings(bindings);
}

export function getSessionExpertBinding(workspaceId: string, sessionId: string): SessionExpertBinding | null {
  const workspace = workspaceId.trim();
  const session = sessionId.trim();
  if (!workspace || !session) return null;
  // Never fall back to the same session id in a different workspace. Remote
  // workers may legitimately issue identical session ids.
  return readBindings().get(bindingKey(workspace, session)) ?? null;
}

export function removeSessionExpertBinding(workspaceId: string, sessionId: string): void {
  const bindings = readBindings();
  if (!bindings.delete(bindingKey(workspaceId.trim(), sessionId.trim()))) return;
  writeBindings(bindings);
}

export function updateSessionExpertBindingRevision(
  workspaceId: string,
  sessionId: string,
  revision: string,
  displayName?: string,
): SessionExpertBinding | null {
  const current = getSessionExpertBinding(workspaceId, sessionId);
  const nextRevision = revision.trim();
  if (!current || !nextRevision) return null;
  const next = {
    ...current,
    revision: nextRevision,
    ...(displayName?.trim() ? { displayName: displayName.trim() } : {}),
  };
  try {
    setSessionExpertBinding(next);
  } catch {
    return current;
  }
  return next;
}

function effectiveRevisionKey(workspaceId: string, slug: string): string {
  return `${encodeURIComponent(workspaceId.trim())}::${encodeURIComponent(slug.trim())}`;
}

function readEffectiveRevisions(): Record<string, string> {
  try {
    const raw = localStorage.getItem(EFFECTIVE_REVISION_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return {};
  }
}

export function getEffectiveExpertRevision(workspaceId: string, slug: string): string | null {
  return readEffectiveRevisions()[effectiveRevisionKey(workspaceId, slug)] ?? null;
}

export function setEffectiveExpertRevision(workspaceId: string, slug: string, revision: string): void {
  try {
    const next = readEffectiveRevisions();
    next[effectiveRevisionKey(workspaceId, slug)] = revision.trim();
    localStorage.setItem(EFFECTIVE_REVISION_KEY, JSON.stringify(next));
  } catch {
    // Effective revision metadata is an optimization only. A storage quota or
    // privacy-mode failure must not turn a verified reload into a failed send.
  }
}

export function shouldReloadExpertProjection(input: {
  action: "installed" | "updated" | "unchanged" | undefined;
  effectiveRevision: string | null;
  sourceRevision: string;
  primaryAgentReadable: boolean;
}): boolean {
  return input.action !== "unchanged"
    || input.effectiveRevision !== input.sourceRevision
    || !input.primaryAgentReadable;
}

export type ExpertManagerFinalizationResult =
  | {
      ok: true;
      status: "unchanged";
      revision: string;
      name?: string;
    }
  | {
      ok: true;
      status: "updated";
      revision: string;
      name?: string;
      syncAction: "installed" | "updated" | "unchanged";
      skillIds: string[];
    }
  | {
      ok: false;
      sourceChanged: boolean;
      error: string;
    };

export async function finalizeExpertManagerTransaction(input: {
  slug: string;
  kind: "expert" | "team";
  primaryAgentId: string;
  previousRevision: string;
  inspect: () => Promise<{
    ok: boolean;
    slug?: string;
    kind?: "expert" | "team";
    primaryAgentId?: string;
    revision?: string;
    name?: string;
    error?: string;
  }>;
  sync: (revision: string) => Promise<{
    ok: boolean;
    action?: "installed" | "updated" | "unchanged";
    skillIds?: string[];
    error?: string;
  }>;
  reload: () => Promise<void>;
  readback: () => Promise<{ agentIds: string[]; skillIds: string[] }>;
}): Promise<ExpertManagerFinalizationResult> {
  let sourceChanged = false;
  try {
    const inspected = await input.inspect();
    if (
      !inspected.ok
      || !inspected.revision
      || inspected.slug !== input.slug
      || inspected.kind !== input.kind
      || inspected.primaryAgentId !== input.primaryAgentId
    ) {
      throw new Error(inspected.error || "专家管理完成后源包身份核验失败。");
    }
    if (inspected.revision === input.previousRevision) {
      return { ok: true, status: "unchanged", revision: inspected.revision, name: inspected.name };
    }

    sourceChanged = true;
    const synced = await input.sync(inspected.revision);
    if (!synced.ok) throw new Error(synced.error || "投影同步失败");
    const skillIds = synced.skillIds ?? [];
    await input.reload();
    const readback = await input.readback();
    if (!readback.agentIds.includes(input.primaryAgentId)) {
      throw new Error(`reload 后未读回主 Agent：${input.primaryAgentId}`);
    }
    const missingSkills = skillIds.filter((skillId) => !readback.skillIds.includes(skillId));
    if (missingSkills.length > 0) {
      throw new Error(`reload 后未读回 Skill：${missingSkills.join("、")}`);
    }
    return {
      ok: true,
      status: "updated",
      revision: inspected.revision,
      name: inspected.name,
      syncAction: synced.action ?? "updated",
      skillIds,
    };
  } catch (error) {
    return {
      ok: false,
      sourceChanged,
      error: error instanceof Error ? error.message : "专家更新核验失败",
    };
  }
}

export function expertManagerInvocationError(
  binding: SessionExpertBinding | null,
  workspaceType: string | null | undefined,
): string | null {
  if (!binding) return "当前对话没有绑定可修改的专家或专家团。";
  if (workspaceType === "remote") return "远程工作空间暂不支持修改“我的专家”。请切换到本地工作空间。";
  if (binding.packageSource !== "my-experts") return "市场预设不能直接修改。请先复制到“我的专家”后再试。";
  return null;
}

export function expertManagerSkillCard(): {
  name: string;
  displayName: string;
  path: string;
  description: string;
} {
  return {
    name: MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
    displayName: "修改当前专家/专家团",
    path: "mobilework://builtin-skill/mobilework-expert-manager",
    description: "展示变更摘要和差异，确认后持久更新当前“我的专家”。",
  };
}
