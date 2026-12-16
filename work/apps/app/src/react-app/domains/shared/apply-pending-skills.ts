import { toast } from "@/components/ui/sonner";
import { globalSkillApplicationClient } from "./skill-application-client";
import { invalidateSkillApplicationState } from "./skill-application-query";
import { invalidateSessionSkillDisplayState } from "./skill-display-query";

/** 失败的技能发布可显式重试；不接触引擎重载、工作区忙碌状态或会话生命周期。 */
export async function applyPendingSkillsNow(): Promise<void> {
  try {
    await globalSkillApplicationClient.applyRuntimeSkills();
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
  } finally {
    await Promise.all([invalidateSkillApplicationState(), invalidateSessionSkillDisplayState()]);
  }
}
