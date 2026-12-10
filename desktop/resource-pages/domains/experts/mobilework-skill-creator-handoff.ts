import {
  LEGACY_SKILL_CREATOR_SKILL_ID,
  LEGACY_SKILL_MANAGER_SKILL_ID,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
} from "../shared/skill-id-aliases";
import {
  clearPendingManagerComposerHandoff,
  createManagerHandoffRequestId,
  peekPendingManagerComposerHandoff,
  stageManagerComposerHandoff,
  type ManagerComposerHandoff,
} from "./manager-composer-handoff";

export {
  LEGACY_SKILL_CREATOR_SKILL_ID,
  LEGACY_SKILL_MANAGER_SKILL_ID,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
};

export const MOBILEWORK_SKILL_CREATOR_PROMPT = "请帮我创建一个可以实现「……」的 skill";

export type PendingMobileWorkSkillCreatorDraft = {
  skillId: typeof MOBILEWORK_SKILL_CREATOR_SKILL_ID;
  prompt: typeof MOBILEWORK_SKILL_CREATOR_PROMPT;
};

export function buildMobileWorkSkillCreatorDraft(): PendingMobileWorkSkillCreatorDraft {
  return {
    skillId: MOBILEWORK_SKILL_CREATOR_SKILL_ID,
    prompt: MOBILEWORK_SKILL_CREATOR_PROMPT,
  };
}

export function formatMobileWorkSkillCreatorDraft(draft: PendingMobileWorkSkillCreatorDraft): string {
  return `[skill ${draft.skillId}] ${draft.prompt}`;
}

export function stageMobileWorkSkillCreatorHandoff(
  workspaceId: string,
  requestId: string = createManagerHandoffRequestId(),
): ManagerComposerHandoff {
  return stageManagerComposerHandoff({
    requestId,
    workspaceId,
    action: "create-skill",
    ...buildMobileWorkSkillCreatorDraft(),
  });
}

export function peekPendingMobileWorkSkillCreatorDraft(): PendingMobileWorkSkillCreatorDraft | null {
  const pending = peekPendingManagerComposerHandoff();
  if (!pending || pending.action !== "create-skill") return null;
  return buildMobileWorkSkillCreatorDraft();
}

export function clearPendingMobileWorkSkillCreatorDraft(): void {
  clearPendingManagerComposerHandoff();
}
