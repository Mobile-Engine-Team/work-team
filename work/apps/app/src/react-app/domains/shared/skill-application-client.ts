import { createOpenworkServerClient } from "@/app/lib/openwork-server";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";

async function resolveSkillClient() {
  const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
  if (!normalizedBaseUrl) throw new Error("openwork connection unavailable");
  return createOpenworkServerClient({ baseUrl: normalizedBaseUrl, token: resolvedToken || undefined });
}

/** 技能策略按账号共享；查询和重新发布都不依赖活跃工作区或会话。 */
export const globalSkillApplicationClient = {
  async getRuntimeSkillsApplication() { return (await resolveSkillClient()).getRuntimeSkillsApplication(); },
  async applyRuntimeSkills() { return (await resolveSkillClient()).applyRuntimeSkills(); },
};
