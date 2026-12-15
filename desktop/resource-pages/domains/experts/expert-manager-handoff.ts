import { accountStorageKey } from "@/app/lib/execution-identity";
import {
  clearPendingManagerComposerHandoff,
  createManagerHandoffRequestId,
  peekPendingManagerComposerHandoff,
  stageManagerComposerHandoff,
  type ManagerComposerHandoff,
} from "./manager-composer-handoff";

export const MOBILEWORK_EXPERT_MANAGER_SKILL_ID = "mobilework-expert-manager";

export type PendingExpertManagerDraft = {
  kind: "expert" | "team";
  skillId: typeof MOBILEWORK_EXPERT_MANAGER_SKILL_ID;
  prompt: string;
};

const PENDING_EXPERT_KEY = "mobilework.pendingExpert";
const ACTIVE_LEAD_AGENT_KEY = "mobilework.activeLeadAgent";
const EXPERT_SELECTED_EVENT = "mobilework:expert-selected";
const ACTIVE_LEAD_AGENT_EVENT = "mobilework:active-lead-agent";

const PROMPTS: Record<PendingExpertManagerDraft["kind"], string> = {
  expert: "帮我创建一个 XXX 专家，擅长 XXXXX。我的经验是：[请补充你的行业背景、相关经验]",
  team: "帮我创建一个 XXX 专家团，用于 XXXXX。团队成员和流程是：[请补充角色分工、SOP、资料来源]",
};

export function buildExpertManagerEditPrompt(kind: PendingExpertManagerDraft["kind"], id: string): string {
  const target = id.trim();
  const label = kind === "team" ? "专家团" : "专家";
  return `帮我修改${label}：[${target}]，增加/优化[请补充你希望新增/优化的技能或知识领域等]方面的能力`;
}

function clearPreviousExpertSelection(): void {
  try {
    localStorage.removeItem(accountStorageKey(PENDING_EXPERT_KEY));
    window.dispatchEvent(new CustomEvent(EXPERT_SELECTED_EVENT, { detail: null }));
    localStorage.removeItem(accountStorageKey(ACTIVE_LEAD_AGENT_KEY));
    window.dispatchEvent(new CustomEvent(ACTIVE_LEAD_AGENT_EVENT, { detail: null }));
  } catch {
    /* ignore */
  }
}

export function buildExpertManagerDraft(
  kind: PendingExpertManagerDraft["kind"],
  target?: { action: "edit"; id: string },
): PendingExpertManagerDraft {
  return {
    kind,
    skillId: MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
    prompt: target?.action === "edit" ? buildExpertManagerEditPrompt(kind, target.id) : PROMPTS[kind],
  };
}

export function stageExpertManagerHandoff(
  workspaceId: string,
  kind: PendingExpertManagerDraft["kind"],
  target?: { action: "edit"; id: string },
  requestId: string = createManagerHandoffRequestId(),
): ManagerComposerHandoff {
  const draft = buildExpertManagerDraft(kind, target);
  const action = target?.action === "edit"
    ? kind === "team" ? "edit-team" : "edit-expert"
    : kind === "team" ? "create-team" : "create-expert";
  clearPreviousExpertSelection();
  return stageManagerComposerHandoff({
    requestId,
    workspaceId,
    action,
    skillId: draft.skillId,
    prompt: draft.prompt,
  });
}

export function peekPendingExpertManagerDraft(): PendingExpertManagerDraft | null {
  const pending = peekPendingManagerComposerHandoff();
  if (!pending || pending.skillId !== MOBILEWORK_EXPERT_MANAGER_SKILL_ID) return null;
  const kind = pending.action === "create-team" || pending.action === "edit-team"
    ? "team"
    : "expert";
  return {
    kind,
    skillId: MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
    prompt: pending.prompt,
  };
}

export function clearPendingExpertManagerDraft(): void {
  clearPendingManagerComposerHandoff();
}

export function formatExpertManagerDraft(draft: PendingExpertManagerDraft): string {
  return `[skill ${draft.skillId}] ${draft.prompt}`;
}
