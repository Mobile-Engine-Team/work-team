import { createSkillPolicyPlugin } from "./skill-policy-core.js";
import { createRuntimeContextPrompts, type ContextPluginInput } from "./context-prompt-runtime-core.js";

export const MobileWorkSkillPolicy = async (ctx: ContextPluginInput = {}) => {
  // 两项仅对新会话入组；关闭后已有固定记录仍按原身份重放。
  const context = createRuntimeContextPrompts(ctx);
  return createSkillPolicyPlugin(undefined, context);
};
export default MobileWorkSkillPolicy;
