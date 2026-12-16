import type { SkillOverlayState } from "./index.mjs";
export type SkillSnapshot = { revision: string; enabled: Record<string, boolean> };
export type SkillPolicyFile = { version: 1; desired: SkillSnapshot; published: SkillSnapshot | null };
export type SkillApplicationState = {
  desiredRevision: string | null;
  appliedRevision: string | null;
  state: "pending" | "applying" | "applied" | "failed";
  /** 已保存但尚未生效的技能 id（desired 与**引擎可见覆盖层**的差集）。 */
  pendingSkillIds: string[];
  error?: string;
};
export function mobileworkSkillPolicyPath(env?: Record<string, string | undefined>): string;
export function createSkillSnapshot(enabled: Record<string, boolean>): SkillSnapshot;
/** 已保存但尚未生效的技能 id —— 「未生效」徽标的唯一判据（基线 = 引擎可见覆盖层内容）。 */
export function listPendingSkillIds(desired: SkillSnapshot | null, overlay: SkillOverlayState): string[];
export function readSkillPolicy(file?: string): Promise<SkillPolicyFile | null>;
export function writeSkillPolicy(value: SkillPolicyFile, file?: string): Promise<void>;

export function readPublishedSkillSnapshot(file?: string): Promise<SkillSnapshot | null>;
export function skillPolicyPermissions(snapshot: SkillSnapshot | null): Record<string, "allow" | "deny">;
