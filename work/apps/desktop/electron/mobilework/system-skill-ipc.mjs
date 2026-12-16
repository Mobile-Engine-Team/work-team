import { ensureExpertManagerSkill, inspectExpertManagerSkill } from "./engine.mjs";

/** Fixed-purpose IPC target: caller payload can never select another skill. */
export async function ensureExpertManagerSkillFromIpc(_payload = undefined) {
  return ensureExpertManagerSkill();
}

export async function inspectExpertManagerSkillFromIpc(_payload = undefined) {
  return inspectExpertManagerSkill();
}
