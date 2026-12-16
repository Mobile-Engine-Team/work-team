import { canonicalizeSkillTokens, canonicalSkillId } from "../shared/skill-id-aliases";

/**
 * 技能「试一试」→ 新建任务 hand-off。与任务内点选技能一致：只预填
 * `[skill <id>]` 胶囊，不附带基础提示语/描述正文。
 * 暂存到 localStorage 后跳 /session；SessionRoute 消费并停在草稿页。
 */

const KEY = "mobilework.pendingSkillTryoutDraft";

export function setPendingSkillTryoutDraft(draft: string): void {
  try {
    localStorage.setItem(KEY, draft);
  } catch {
    /* ignore */
  }
}

export function peekPendingSkillTryoutDraft(): string | null {
  try {
    const draft = localStorage.getItem(KEY);
    return draft === null ? null : canonicalizeSkillTokens(draft);
  } catch {
    return null;
  }
}

export function consumePendingSkillTryoutDraft(): string | null {
  const draft = peekPendingSkillTryoutDraft();
  if (draft === null) return null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  return draft;
}

/** 组装「试一试」预填：仅 `[skill <id>]`，与任务内技能面板勾选一致。 */
export function buildSkillTryoutDraft(skill: {
  id: string;
  name?: string;
}): string {
  const tokenName = canonicalSkillId(skill.id) || canonicalSkillId(skill.name ?? "");
  return tokenName ? `[skill ${tokenName}] ` : "";
}
