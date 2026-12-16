import { requestEngineReload } from "@/react-app/kernel/engine-reload";
import { readActiveWorkspaceId } from "@/react-app/shell/session-memory";
import { invalidateSkillApplicationState } from "./skill-application-query";

/**
 * 「立即生效」：请求一次引擎重载，忙时由 `requestEngineReload(mode:"prompt")` 弹三选一
 * （立即终止并生效 / 等待会话结束后生效 / 取消）。
 *
 * 此入口只用于专家、连接器等配置；显式工作区优先，否则取活跃工作区。
 * 技能的重新发布使用 apply-pending-skills，不进入重载生命周期。
 */
export async function applyPendingConfigNow(workspaceId?: string): Promise<void> {
  const target = workspaceId?.trim() || readActiveWorkspaceId();
  if (!target) return;
  await requestEngineReload(target, { mode: "prompt", promptOrigin: "user", ifChanged: true });
  await invalidateSkillApplicationState();
}
